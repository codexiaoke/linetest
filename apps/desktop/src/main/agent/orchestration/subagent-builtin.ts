import type {
  BuiltinDirectorToolName,
  SubagentActivityItem,
  SubagentReadOnlyVideoToolName,
  SubagentRole,
} from '@linetest/contracts';
import { parseVideoToolInput } from '../../../acp-bridge/compact-tools.js';
import { stripToolOutputImages } from '../acp/acp-stream-utils.js';
import type { DirectorWorker } from '../builtin/engine/index.js';
import type { WorkerProviderConfig, WorkerTurnEvent } from '../builtin/worker-protocol.js';
import {
  compactContent,
  compactRemoteContent,
  publicFailure,
  type ToolBlock,
} from '../runtime/tool-content.js';
import {
  SubagentActivityTracker,
  assertSubagentReadOnlyCall,
  buildSubagentSystemPrompt,
  buildSubagentTools,
  subagentToolProgressLabel,
  type SubagentLiveProgress,
} from './subagent-tools.js';

export interface SubagentRunInput {
  readonly id: string;
  readonly task: string;
  readonly role?: SubagentRole | undefined;
  readonly reviewSkill?: string;
  /** 仅在通道保留画布图像时记入本轮复查，不能按原始请求推断取图成功。 */
  readonly onPreview?: (value: unknown) => void;
  readonly signal: AbortSignal;
  readonly clean: (text: string) => string;
  readonly onProgress: (update: SubagentLiveProgress) => void;
}

export interface SubagentReadOnlyExecutor {
  readonly webEnabled: boolean;
  readonly callVideoTool: (
    name: SubagentReadOnlyVideoToolName,
    input: unknown,
    signal: AbortSignal,
  ) => Promise<unknown>;
  readonly callWebTool?: (
    name: Exclude<BuiltinDirectorToolName, 'update_plan'>,
    input: unknown,
    signal: AbortSignal,
  ) => Promise<unknown>;
}

export interface SubagentRunResult {
  readonly text: string;
  readonly items: readonly SubagentActivityItem[];
}

export interface BuiltinSubagentOptions {
  readonly worker: DirectorWorker;
  readonly config: WorkerProviderConfig;
  readonly supportsImages: boolean;
  readonly executor: SubagentReadOnlyExecutor;
}

type ToolCallEvent = Extract<WorkerTurnEvent, { type: 'tool_call' }>;

async function executeReadOnlyCall(
  call: ToolCallEvent,
  opts: BuiltinSubagentOptions,
  input: SubagentRunInput,
  tracker: SubagentActivityTracker,
): Promise<{ content: ToolBlock[]; isError: boolean }> {
  const { clean, signal } = input;
  const { executor, supportsImages } = opts;
  try {
    signal.throwIfAborted();
    const kind = assertSubagentReadOnlyCall(call.name, call.args, executor.webEnabled);
    if (kind === 'video') {
      const name = call.name as SubagentReadOnlyVideoToolName;
      const checked = parseVideoToolInput(name, call.args);
      const raw = await executor.callVideoTool(name, checked, signal);
      const value = supportsImages ? raw : stripToolOutputImages(name, raw);
      tracker.observePreview(name, value);
      return { content: compactContent(value, clean, true, supportsImages), isError: false };
    }
    if (!executor.callWebTool) throw new Error('当前工作台未接入联网查资料');
    const name = call.name as Exclude<BuiltinDirectorToolName, 'update_plan'>;
    const raw = await executor.callWebTool(name, call.args, signal);
    return { content: compactRemoteContent(raw, clean), isError: false };
  } catch (error) {
    return { content: [{ type: 'text', text: publicFailure(error, clean) }], isError: true };
  }
}

async function handleToolCall(
  call: ToolCallEvent,
  tracker: SubagentActivityTracker,
  opts: BuiltinSubagentOptions,
  input: SubagentRunInput,
) {
  const { clean, signal, onProgress } = input;
  if (signal.aborted) return;
  const toolCallId = clean(call.callId);
  const name = clean(call.name);
  tracker.upsertTool(
    {
      toolCallId,
      title: name,
      name,
      status: 'in_progress',
      inputText: clean(JSON.stringify(call.args)),
    },
    subagentToolProgressLabel(call.name, call.args),
  );
  onProgress(tracker.snapshot());

  const { content, isError } = await executeReadOnlyCall(call, opts, input, tracker);
  if (signal.aborted) return;
  const outputText = content
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n');
  tracker.upsertTool({
    toolCallId,
    status: isError ? 'failed' : 'completed',
    outputText: clean(outputText),
  });
  onProgress(tracker.snapshot());
  await opts.worker.sendToolResult({
    turnId: call.turnId,
    callId: call.callId,
    content,
    isError,
  });
}

/** 启动独立内置 Worker 运行具备只读检查工具的子智能体，保留思考与工具轨迹。 */
export async function runBuiltinSubagent(
  input: SubagentRunInput,
  opts: BuiltinSubagentOptions,
): Promise<SubagentRunResult> {
  const { signal, id, task, role, clean, onProgress } = input;
  const { worker, config, executor } = opts;
  const tracker = new SubagentActivityTracker(clean, input.onPreview);
  const inFlight = new Set<Promise<void>>();
  const cancel = () => {
    void worker.cancelTurn(id).catch(() => {});
    void worker.dispose().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  const off = worker.subscribeTurnEvents((event) => {
    if (event.turnId !== id) return;
    if (event.type === 'stream_event' && event.event === 'text') {
      tracker.appendText(event.delta);
      onProgress(tracker.snapshot());
      return;
    }
    if (event.type === 'stream_event' && event.event === 'thinking') {
      tracker.appendThought(event.delta);
      onProgress(tracker.snapshot());
      return;
    }
    if (event.type === 'tool_call') {
      const pending = handleToolCall(event, tracker, opts, input)
        .catch(() => {})
        .finally(() => inFlight.delete(pending));
      inFlight.add(pending);
    }
  });
  try {
    signal.throwIfAborted();
    await worker.start();
    signal.throwIfAborted();
    const reply = await worker.startTurn({
      turnId: id,
      conversationId: id,
      config,
      systemPrompt: buildSubagentSystemPrompt(role, opts.supportsImages, input.reviewSkill),
      tools: buildSubagentTools(executor.webEnabled),
      transcript: [],
      userMessage: { text: task },
    });
    await Promise.allSettled(inFlight);
    signal.throwIfAborted();
    if (reply.turnId !== id || reply.stopReason !== 'stop')
      throw new Error('子智能体任务未正常完成');
    return tracker.result(role);
  } finally {
    off();
    signal.removeEventListener('abort', cancel);
    await worker.dispose();
  }
}
