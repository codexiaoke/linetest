import { randomUUID } from 'node:crypto';
import { SubagentRoleSchema, type VideoToolInput, type VideoToolOutput } from '@linetest/contracts';
import type { DirectorOrchestratorServices } from '../../agent/video-tools/tool-context.js';
import type { HostRequest, OpenWork, WorkbenchHostContext } from '../types.js';
import { prepareRecheck } from './film-recheck.js';
import { listOrchestratorCapabilities, resolveSubagentTarget } from './capabilities.js';
import {
  buildSubagentExecutor,
  launchSubagent,
  type ReadOnlyVideoToolCall,
} from './subagent-runner.js';
import {
  awaitSubagentRun,
  buildTaskReceipt,
  deriveSubagentTitle,
  formatContinuationPrompt,
  scheduleParentWake,
} from './subagent-wake.js';

export type { ReadOnlyVideoToolCall } from './subagent-runner.js';

type ContinueReq = Extract<HostRequest, { type: 'continue_assistant' }>;
type StopReq = Extract<HostRequest, { type: 'stop_assistant' }>;

const DEFAULT_WAIT_MS = 45_000;
const MAX_WAIT_MS = 120_000;

function findContinuation(work: OpenWork, conversationId: string, previousId: string) {
  const history = work.editor.repo.index.assistants.list(conversationId);
  const previous = history.find((item) => item.id === previousId);
  if (!previous?.threadId || !previous.target) {
    throw new Error('找不到原协作子智能体记录，请重新发起委派');
  }
  const turns = history.filter((item) => item.threadId === previous.threadId);
  const runningInThread = [...(work.assistantRuns?.values() ?? [])].some(
    (run) => run.threadId === previous.threadId,
  );
  if (runningInThread) throw new Error('该子智能体仍在运行中，请等待它完成或先停止');
  return { previous, turns };
}

function resolveDelegationDraft(
  work: OpenWork,
  editor: OpenWork['editor'],
  conversationId: string,
  input: VideoToolInput<'delegate_task'>,
) {
  if (!input.continueTaskId) {
    return {
      threadId: randomUUID() as string,
      promptText: input.task,
      role: input.role,
      targetRef: input.target,
      title: deriveSubagentTitle(input.title, input.task),
    };
  }
  const { previous, turns } = findContinuation(work, conversationId, input.continueTaskId);
  if (
    input.recheck &&
    (previous.role !== 'review' || previous.status !== 'completed' || turns.at(-1) !== previous)
  ) {
    throw new Error('增量复查须追问当前线程最后一次已完成的审片任务');
  }
  const recheck = input.recheck && prepareRecheck(editor, input.recheck);
  // 定向复查只带指定轮的任务和文字结论，普通追问继续保留完整问答。
  const prompt = formatContinuationPrompt(recheck ? [previous] : turns, input.task);
  return {
    threadId: previous.threadId ?? previous.id,
    recheck,
    promptText: recheck ? prompt + '\n\n' + recheck.prompt : prompt,
    // 复查只继承已知角色。旧任务可能未记录或使用了历史角色名。
    role: input.role ?? SubagentRoleSchema.safeParse(previous.role).data,
    targetRef: input.target ?? previous.target,
    title: input.title?.trim() || previous.title || deriveSubagentTitle(undefined, previous.task),
  };
}

async function runDelegateTask(params: {
  ctx: WorkbenchHostContext;
  work: OpenWork;
  editor: OpenWork['editor'];
  conversationId: string;
  input: VideoToolInput<'delegate_task'>;
  callSignal: AbortSignal;
  callReadOnlyTool: ReadOnlyVideoToolCall;
}): Promise<VideoToolOutput<'delegate_task'>> {
  const { ctx, work, conversationId, input, callSignal, callReadOnlyTool } = params;
  const draft = resolveDelegationDraft(work, params.editor, conversationId, input);
  const resolved = resolveSubagentTarget(ctx, work, draft.targetRef, input.model);
  const mode = input.mode ?? 'async';
  const run = launchSubagent({
    ctx,
    work,
    conversationId,
    threadId: draft.threadId,
    resolved,
    displayTask: input.recheck
      ? '【增量复查】' +
        input.recheck.rangesSec.map((r) => r.join('–') + ' 秒').join('、') +
        '\n' +
        input.task
      : input.task,
    recheck: draft.recheck,
    promptText: draft.promptText,
    title: draft.title,
    role: draft.role,
    origin: 'delegated',
    wakePolicy: mode === 'wait' ? 'settled_only' : 'always',
    executor: buildSubagentExecutor(ctx, callReadOnlyTool, resolved.exposeLocalPaths),
  });
  const runningReceipt = {
    id: run.id,
    threadId: run.threadId,
    title: run.title,
    target: run.target,
    label: run.label,
    task: input.task,
    status: 'running' as const,
    progress: run.progress,
    result: '',
  };
  if (mode !== 'wait') return buildTaskReceipt(runningReceipt);
  const waitMs = Math.min(MAX_WAIT_MS, Math.max(1000, input.timeoutMs ?? DEFAULT_WAIT_MS));
  const outcome = await awaitSubagentRun(run, waitMs, callSignal);
  if (outcome.settled) {
    work.subagentDelivery?.set(run.id, 'delivered');
    return buildTaskReceipt({ ...runningReceipt, status: outcome.status, result: outcome.result });
  }
  // 等待超时或父回合取消：升级为异步自动唤醒，确保结果完成后仍送回主导演。
  run.wakePolicy = 'always';
  if (!work.assistantRuns?.has(run.id) && work.subagentDelivery?.get(run.id) === 'pending') {
    scheduleParentWake(ctx, work, conversationId);
  }
  return buildTaskReceipt({ ...runningReceipt, progress: run.progress }, { waitTimedOut: true });
}

function readTaskStatus(work: OpenWork, conversationId: string, taskId: string) {
  const live = work.assistantRuns?.get(taskId);
  if (live && live.conversationId === conversationId) {
    return buildTaskReceipt({
      id: live.id,
      threadId: live.threadId,
      title: live.title,
      target: live.target,
      label: live.label,
      task: live.title,
      status: 'running',
      progress: live.progress,
      result: live.text,
    });
  }
  const saved = work.editor.repo.index.assistants
    .list(conversationId)
    .find((item) => item.id === taskId);
  if (!saved) throw new Error('找不到对应的子智能体任务：' + taskId);
  if (saved.status !== 'running' && work.subagentDelivery?.get(saved.id) === 'pending') {
    work.subagentDelivery.set(saved.id, 'delivered');
  }
  return buildTaskReceipt(saved);
}

async function cancelDelegatedTask(work: OpenWork, conversationId: string, taskId: string) {
  const live = work.assistantRuns?.get(taskId);
  if (live && live.conversationId === conversationId) {
    work.subagentDelivery?.set(live.id, 'disposed');
    live.cancel.abort();
    await live.done;
    return { taskId: live.id, status: 'cancel_requested' as const };
  }
  const saved = work.editor.repo.index.assistants
    .list(conversationId)
    .find((item) => item.id === taskId);
  if (!saved) throw new Error('找不到对应的子智能体任务：' + taskId);
  work.subagentDelivery?.set(saved.id, 'disposed');
  return {
    taskId: saved.id,
    status: saved.status === 'running' ? ('interrupted' as const) : saved.status,
  };
}

/** 为主导演构造标准编排工具服务，支持同步等待、异步并发与自动唤醒主导演。 */
export function createOrchestratorServices(
  ctx: WorkbenchHostContext,
  work: OpenWork,
  { conversationId, editor }: { conversationId: string; editor: OpenWork['editor'] },
  callReadOnlyTool: ReadOnlyVideoToolCall,
): DirectorOrchestratorServices {
  return {
    capabilities: (input) => listOrchestratorCapabilities(ctx, work, conversationId, input),
    delegateTask: (input, callSignal) =>
      runDelegateTask({ ctx, work, editor, conversationId, input, callSignal, callReadOnlyTool }),
    taskStatus: (input) => readTaskStatus(work, conversationId, input.taskId),
    taskCancel: (input) => cancelDelegatedTask(work, conversationId, input.taskId),
  };
}

function checkScope(current: OpenWork, req: ContinueReq | StopReq) {
  if (
    req.workId !== current.workId ||
    req.conversationId !== current.editor.log.state.activeConversationId
  ) {
    throw new Error('作品或对话已切换，请刷新后重试');
  }
}

/** 用户在子智能体详情面板手动追问：沿用原模型与只读作品工具，不反向打扰主导演。 */
export function continueAssistant(
  ctx: WorkbenchHostContext,
  work: OpenWork,
  req: ContinueReq,
  callReadOnlyTool: ReadOnlyVideoToolCall,
) {
  checkScope(work, req);
  const { previous, turns } = findContinuation(work, req.conversationId, req.previousId);
  if (turns.at(-1)?.id !== req.previousId) {
    throw new Error('这段子智能体对话已有新回复，请查看后重试');
  }
  const resolved = resolveSubagentTarget(ctx, work, previous.target);
  const run = launchSubagent({
    ctx,
    work,
    conversationId: req.conversationId,
    threadId: previous.threadId ?? previous.id,
    resolved,
    displayTask: req.task,
    promptText: formatContinuationPrompt(turns, req.task),
    title: previous.title ?? deriveSubagentTitle(undefined, previous.task),
    role: SubagentRoleSchema.safeParse(previous.role).data,
    origin: 'user',
    wakePolicy: 'none',
    executor: buildSubagentExecutor(ctx, callReadOnlyTool, resolved.exposeLocalPaths),
  });
  return run.done;
}

/** 用户在界面点击停止某个子智能体：立即中止并取消自动唤醒。 */
export function stopAssistant(_ctx: WorkbenchHostContext, current: OpenWork, req: StopReq) {
  checkScope(current, req);
  const active = current.assistantRuns?.get(req.taskId);
  if (!active || active.conversationId !== req.conversationId) {
    throw new Error('子智能体任务已结束');
  }
  current.subagentDelivery?.set(active.id, 'disposed');
  active.cancel.abort();
  return active.done;
}

/** 删除对话或清空历史前停止该对话全部子智能体并清理唤醒定时器，防止迟到回包入库。 */
export async function releaseAssistant(work: OpenWork, conversationId: string | undefined) {
  if (!conversationId) return;
  const timer = work.subagentWakeTimers?.get(conversationId);
  if (timer) {
    clearTimeout(timer);
    work.subagentWakeTimers?.delete(conversationId);
  }
  const matching = [...(work.assistantRuns?.values() ?? [])].filter(
    (run) => run.conversationId === conversationId,
  );
  for (const run of matching) {
    work.subagentDelivery?.set(run.id, 'disposed');
    run.cancel.abort();
  }
  await Promise.allSettled(matching.map((run) => run.done));
}
