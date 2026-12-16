import {
  Agent,
  type AgentTool,
  type AgentMessage,
  type AgentTurnContext,
} from '@earendil-works/pi-agent-core';
import type { AssistantMessage, Message } from '@earendil-works/pi-ai';
import type { DirectorUsageStats } from '@linetest/contracts';
import { z } from 'zod';
import {
  compactionRatio,
  estimateMessagesTokens,
  modelMessages,
  needsCompaction,
  restoreTranscript,
  snapshot,
  userText,
} from './worker-context.js';
import { compactWithSummary } from './worker-summary.js';
import type { Target } from './worker-models.js';
import type { WorkerToolResult, WorkerTurn, WorkerTurnEvent } from './worker-protocol.js';
import { turnStream } from './engine/worker-stream.js';

const MAX_CONTINUATIONS = 5;
const BREAKER_LIMIT = 3;
const MAX_CONSECUTIVE_ALL_ERROR_STEPS = 12;

function isMessage(m: AgentMessage): m is Message {
  return ['system', 'assistant', 'toolResult', 'user'].includes(m.role);
}

function toolSignature(name: string, args: unknown) {
  return JSON.stringify([name, args], (_key, item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)));
  });
}

type Emit = (event: WorkerTurnEvent) => void;

function stats(
  request: WorkerTurn,
  selected: Target,
  message?: AssistantMessage,
): DirectorUsageStats {
  const usage = message?.usage;
  const contextWindow = selected.model.contextWindow;
  const contextTokens = usage?.totalTokens ?? 0;
  return {
    providerId: request.config.provider,
    modelId: message?.model ?? request.config.model,
    inputTokens: usage?.input ?? 0,
    outputTokens: usage?.output ?? 0,
    cacheReadTokens: usage?.cacheRead ?? 0,
    cacheWriteTokens: usage?.cacheWrite ?? 0,
    contextTokens,
    contextWindow,
    contextUsedRatio: contextTokens / contextWindow,
    compactAtRatio: compactionRatio(contextWindow),
  };
}

/** 单个回合独占 Agent、等待队列与续写/熔断状态。不设死步数上限，靠真实熔断与用户取消兜底。 */
export class WorkerLoop {
  private readonly agent: Agent;
  private readonly waiting = new Map<string, (result: WorkerToolResult) => void>();
  private readonly steering = new Map<Message, string>();
  private readonly failures = new Map<string, number>();
  private usage: DirectorUsageStats;
  private continuations = 0;
  private consecutiveErrorSteps = 0;
  private callSeq = 0;
  private stopped = false;
  private readonly turnId: string;
  private readonly report;

  constructor(
    private readonly request: WorkerTurn,
    private readonly selected: Target,
    private readonly send: Emit,
  ) {
    const { turnId, config, tools, transcript, systemPrompt } = request;
    this.turnId = turnId;
    this.report = (event: 'text' | 'thinking' | 'status' | 'done', delta: string) =>
      send({ type: 'stream_event', turnId, event, delta });
    this.usage = stats(request, selected);
    this.agent = new Agent({
      initialState: {
        model: selected.model,
        thinkingLevel: config.thinkingLevel ?? 'off',
        systemPrompt,
        messages: restoreTranscript(transcript),
        tools: tools.map((tool) => this.tool(tool.name)),
      },
      sessionId: request.conversationId,
      steeringMode: 'all',
      toolExecution: 'parallel',
      streamFn: turnStream(config, selected, this.report),
      convertToLlm: (messages) => modelMessages(messages.filter(isMessage), tools),
      prepareRequest: ({ context }, signal) => this.prepare(context, signal),
      finishTurn: (turn) => this.finish(turn),
    });
    this.agent.subscribe((event) => {
      if (event.type === 'message_end' && isMessage(event.message)) this.message(event.message);
      if (event.type === 'turn_end') this.save();
    });
  }

  private async prepare(context: { messages: AgentMessage[] }, signal?: AbortSignal) {
    const size = this.selected.model.contextWindow;
    const messages = context.messages.filter(isMessage);
    if (!needsCompaction(messages, size, this.usage.contextTokens)) return;
    const result = await compactWithSummary({
      messages,
      contextWindow: size,
      selected: this.selected,
      apiKey: this.request.config.apiKey,
      signal,
    });
    if (!result) return;
    this.agent.state.messages = result.messages;
    const compactedTokens = estimateMessagesTokens(result.messages);
    this.usage = {
      ...this.usage,
      contextTokens: compactedTokens,
      contextUsedRatio: compactedTokens / size,
      compactAtRatio: compactionRatio(size),
    };
    this.send({ type: 'usage_update', turnId: this.turnId, usage: this.usage });
    this.report(
      'status',
      result.mode === 'llm'
        ? '已由模型整理较早对话为结构化交接摘要，保留创作目标、进度与近期操作。'
        : `已压缩较早对话（摘要降级：${result.fallbackReason}），保留创作目标与近期操作。`,
    );
    this.save();
    return { context: { ...context, messages: result.messages } };
  }

  private save() {
    this.send({
      type: 'transcript_snapshot',
      turnId: this.turnId,
      transcript: snapshot(this.agent.state.messages.filter(isMessage)),
    });
  }

  private message(message: Message) {
    // 失败或中止回执的 totalTokens=0 不得清零真实上下文用量；成功但未回报 usage 的兼容网关保留既有计数。
    if (
      message.role === 'assistant' &&
      message.stopReason !== 'error' &&
      message.stopReason !== 'aborted'
    ) {
      const next = stats(this.request, this.selected, message);
      this.usage =
        next.contextTokens === 0 && this.usage.contextTokens > 0
          ? { ...this.usage, modelId: next.modelId, providerId: next.providerId }
          : next;
      this.send({ type: 'usage_update', turnId: this.turnId, usage: this.usage });
    }
    if (this.steering.delete(message)) {
      this.send({ type: 'steer_drained', turnId: this.turnId, count: 1 });
    }
  }

  private tool(name: string): AgentTool {
    // 模型看完整工具声明；本地 Pi 不做宽松类型强转，原始参数交宿主用权威 Zod 契约校验。
    // 为每次工具执行分配 Worker 内单调递增的关联 ID，屏蔽第三方兼容网关返回空或重复 toolCall.id 的缺陷。
    return {
      name,
      label: name,
      description: name,
      parameters: { type: 'object' },
      replay: 'never',
      execute: async (_providerCallId, args, signal) => {
        const signature = toolSignature(name, args);
        if ((this.failures.get(signature) ?? 0) >= BREAKER_LIMIT) {
          return {
            content: [{ type: 'text', text: '同一参数已连续失败三次，已阻止重复执行。' }],
            isError: true,
            details: undefined,
            terminate: true,
          };
        }
        const dispatchId = `${this.turnId}:call-${++this.callSeq}`;
        const result = await this.invoke(
          {
            type: 'tool_call',
            turnId: this.turnId,
            callId: dispatchId,
            name,
            args: z.record(z.string(), z.json()).parse(args),
          },
          signal,
        );
        return { content: result.content, isError: result.isError, details: undefined };
      },
    };
  }

  private invoke(call: Extract<WorkerTurnEvent, { type: 'tool_call' }>, signal?: AbortSignal) {
    return new Promise<WorkerToolResult>((resolve, reject) => {
      const abort = () => {
        this.waiting.delete(call.callId);
        reject(new Error('工具调用已取消'));
      };
      if (signal?.aborted) return abort();
      signal?.addEventListener('abort', abort, { once: true });
      this.waiting.set(call.callId, (receipt) => {
        signal?.removeEventListener('abort', abort);
        this.waiting.delete(call.callId);
        resolve(receipt);
      });
      try {
        this.send(call);
      } catch {
        signal?.removeEventListener('abort', abort);
        abort();
      }
    });
  }

  receive(result: WorkerToolResult) {
    const resolve = this.waiting.get(result.callId);
    if (!resolve) return false;
    resolve(result);
    return true;
  }

  steer(text: string) {
    const message = userText(text);
    this.steering.set(message, text);
    this.agent.steer(message);
  }

  cancel() {
    this.stopped = true;
    this.agent.abort();
  }

  /** 按工具参数签名独立累计连续失败次数，并行成功工具不会冲掉其他工具的熔断计数。 */
  private recordBreaker(turn: AgentTurnContext): number {
    let maxRepeated = 0;
    for (const result of turn.toolResults) {
      const call = turn.message.content.find(
        (block) => block.type === 'toolCall' && block.id === result.toolCallId,
      );
      const signature = toolSignature(
        result.toolName,
        call?.type === 'toolCall' ? call.arguments : {},
      );
      if (result.isError) {
        const count = (this.failures.get(signature) ?? 0) + 1;
        this.failures.set(signature, count);
        if (count > maxRepeated) maxRepeated = count;
      } else {
        this.failures.delete(signature);
      }
    }
    return maxRepeated;
  }

  private finish(turn: AgentTurnContext) {
    if (this.stopped) return { action: 'end' as const };
    if (turn.message.stopReason === 'length') {
      if (++this.continuations > MAX_CONTINUATIONS) return { action: 'end' as const };
      this.agent.steer(userText('上次输出已截断，请从断点继续，不要重复已完成的操作。'));
      return;
    }
    const maxRepeated = this.recordBreaker(turn);
    if (maxRepeated > BREAKER_LIMIT) {
      this.report('status', '同一工具参数连续失败，已停止重复尝试。');
      return { action: 'end' as const };
    }
    if (maxRepeated === BREAKER_LIMIT) {
      this.agent.steer(
        userText('同一工具参数连续失败三次，已熔断。禁止重复调用，请换方案或向用户说明限制。'),
      );
      return;
    }
    if (turn.toolResults.length > 0) {
      const allFailed = turn.toolResults.every((result) => result.isError);
      this.consecutiveErrorSteps = allFailed ? this.consecutiveErrorSteps + 1 : 0;
      if (this.consecutiveErrorSteps >= MAX_CONSECUTIVE_ALL_ERROR_STEPS) {
        this.report('status', '连续多步工具调用均失败，已自动暂停，请检查配置或调整指令。');
        return { action: 'end' as const };
      }
    }
  }

  async run() {
    const { id, turnId, userMessage } = this.request;
    this.send({ type: 'turn_started', turnId });
    await this.agent.prompt(userMessage.text, userMessage.images);
    const history = this.agent.state.messages.filter(isMessage);
    const last = history.findLast((m) => m.role === 'assistant');
    const reason = this.stopped ? 'aborted' : (last?.stopReason ?? 'error');
    const stopReason = reason === 'pending' || reason === 'deferred' ? 'error' : reason;
    const undeliveredSteers = [...this.steering.values()];
    this.steering.clear();
    this.report('done', '');
    this.send({
      type: 'turn_ended',
      id,
      turnId,
      stopReason,
      finalTranscript: snapshot(history),
      usage: this.usage,
      ...(stopReason === 'error' ? { errorCode: 'stream_error' as const } : {}),
      ...(undeliveredSteers.length ? { undeliveredSteers } : {}),
    });
  }
}
