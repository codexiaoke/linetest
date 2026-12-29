import type { AssistantTask, DelegatedTaskReceipt } from '@linetest/contracts';
import type { OpenWork, WorkbenchHostContext } from '../types.js';
import type { LiveSubagentRun } from '../work-runtime-pool.js';

const WAKE_COALESCE_MS = 50;
const WAKE_INLINE_BYTES = 16_000;

export const RUNNING_TASK_NEXT =
  '子智能体正在后台运行，完成后会自动唤醒本对话并送回结果。可以继续不依赖结果的工作。如果只剩等待，请立即结束本轮。不要调用 sleep、轮询 task_status 或重复委派。';

export function deriveSubagentTitle(title: string | undefined, task: string): string {
  const raw = (title?.trim() || task.trim()).replace(/\s+/gu, ' ');
  return raw.length > 48 ? raw.slice(0, 48) + '…' : raw || '子智能体任务';
}

export function formatContinuationPrompt(turns: readonly AssistantTask[], task: string): string {
  const exchanges = turns
    .filter((t) => t.status === 'completed')
    .map((t) => ({ 任务: t.task, 回复: t.result }));
  if (!exchanges.length) return task;
  return (
    '以下是本子智能体线程先前的对话记录（JSON）\n' +
    JSON.stringify(exchanges) +
    '\n\n本次新的要求\n' +
    task
  );
}

export function buildTaskReceipt(
  task: Pick<
    AssistantTask,
    'id' | 'threadId' | 'title' | 'target' | 'label' | 'status' | 'result' | 'progress' | 'task'
  >,
  extra?: { waitTimedOut?: boolean; next?: string },
): DelegatedTaskReceipt {
  const running = task.status === 'running';
  return {
    taskId: task.id,
    threadId: task.threadId ?? task.id,
    title: task.title ?? deriveSubagentTitle(undefined, task.task),
    target: task.target ?? 'unknown',
    label: task.label,
    status: task.status,
    summary: running ? null : task.result || null,
    ...(running && task.progress ? { progress: task.progress } : {}),
    ...(extra?.waitTimedOut ? { waitTimedOut: true } : {}),
    ...(running ? { next: extra?.next ?? RUNNING_TASK_NEXT } : {}),
  };
}

export type WaitRunOutcome =
  | { settled: true; status: 'completed' | 'failed' | 'interrupted'; result: string }
  | { settled: false };

export async function awaitSubagentRun(
  run: LiveSubagentRun,
  timeoutMs: number,
  callSignal: AbortSignal,
): Promise<WaitRunOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new Promise((resolve) => {
    const finish = (value: WaitRunOutcome) => {
      if (timer) clearTimeout(timer);
      callSignal.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const onAbort = () => finish({ settled: false });
    if (callSignal.aborted) return finish({ settled: false });
    callSignal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => finish({ settled: false }), timeoutMs);
    void run.done.then((outcome) => finish({ settled: true, ...outcome }));
  });
}

function formatWakeMessage(
  settled: readonly AssistantTask[],
  runningSiblings: readonly LiveSubagentRun[],
): { text: string; summary: string } {
  let remainingBytes = WAKE_INLINE_BYTES;
  const sections = settled.map((task) => {
    const title = task.title || deriveSubagentTitle(undefined, task.task);
    const header = `子智能体「${title}」（${task.label}，taskId: ${task.id}）状态：${task.status}`;
    if (task.result) {
      const detail = `${header}\n${task.result}`;
      const bytes = Buffer.byteLength(detail);
      if (bytes <= remainingBytes) {
        remainingBytes -= bytes;
        return detail;
      }
    }
    return `${header}。请调用 task_status（taskId: ${task.id}）读取完整结果。`;
  });
  if (runningSiblings.length) {
    const names = runningSiblings.map((r) => `「${r.title}」(${r.label})`).join('、');
    sections.push(
      `仍有 ${runningSiblings.length} 个并行子智能体在运行：${names}，完成后会自动继续通知。`,
    );
  }
  const text =
    '【子智能体委派结果回执】以下由你委派的子智能体已完成，请结合其结论直接向用户汇报或推进后续工作（不要向用户重复粘贴系统回执格式）：\n\n' +
    sections.join('\n\n---\n\n');
  const first = settled[0];
  const summary =
    settled.length === 1 && first
      ? `${first.title || first.label} · ${first.status === 'completed' ? '已完成' : '已结束'}`
      : `${settled.length} 个子智能体已完成`;
  return { text, summary };
}

function flushParentWake(ctx: WorkbenchHostContext, work: OpenWork, conversationId: string) {
  work.subagentWakeTimers?.delete(conversationId);
  if (work.disposed || ctx.closed) return;
  const deliveries = work.subagentDelivery;
  if (!deliveries?.size) return;
  const all = work.editor.repo.index.assistants.list(conversationId);
  const ready = all.filter(
    (task) =>
      task.origin === 'delegated' &&
      task.status !== 'running' &&
      deliveries.get(task.id) === 'pending',
  );
  if (!ready.length) return;
  const runningSiblings = [...(work.assistantRuns?.values() ?? [])].filter(
    (run) => run.conversationId === conversationId && run.origin === 'delegated',
  );
  const { text, summary } = formatWakeMessage(ready, runningSiblings);
  const taskIds = ready.map((task) => task.id);
  const woke = work.acp.wakeFromSubagents?.(conversationId, text, { taskIds, summary }) ?? false;
  if (woke) {
    for (const id of taskIds) deliveries.set(id, 'delivered');
  }
}

/** 合并同批次短时间内完成的异步子智能体，统一唤醒主导演。 */
export function scheduleParentWake(
  ctx: WorkbenchHostContext,
  work: OpenWork,
  conversationId: string,
) {
  if (work.disposed || ctx.closed) return;
  const timers = (work.subagentWakeTimers ??= new Map());
  if (timers.has(conversationId)) return;
  const timer = setTimeout(() => flushParentWake(ctx, work, conversationId), WAKE_COALESCE_MS);
  timers.set(conversationId, timer);
}
