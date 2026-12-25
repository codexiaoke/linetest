import { randomUUID } from 'node:crypto';
import type { AssistantTask } from '@linetest/contracts';
import { ProviderRegistry, createRedactor } from '../../agent/builtin/engine/index.js';
import { BuiltinWorkerHost } from '../../agent/builtin/worker-host.js';
import {
  runBuiltinAssistant,
  runCodexAssistant,
  type AssistantInput,
} from '../../agent/session/assistant-task.js';
import type { HostRequest, OpenWork, WorkbenchHostContext } from '../types.js';
import { notifyWork } from '../work-resources.js';

type Start = Extract<HostRequest, { type: 'start_assistant' | 'continue_assistant' }>;
type Stop = Extract<HostRequest, { type: 'stop_assistant' }>;

/** 只接受宿主目录中的具体目标，不接受命令、密钥或地址，也不覆盖主导演的当前选择。 */
function resolveTarget(ctx: WorkbenchHostContext, target: string) {
  if (target === 'codex') {
    const codex = ctx.agents.detectedAgents.find((agent) => agent.id === 'codex');
    if (!codex) throw new Error('未找到可用的 Codex，请检查智能体设置。');
    const resolution = ctx.agents.resolution();
    return {
      label: 'Codex',
      run: (input: AssistantInput) => runCodexAssistant(input, codex, resolution),
    };
  }
  if (!target.startsWith('builtin:')) throw new Error('请选择可用的智能体。');
  if (!ctx.preferences.builtinDisclosureAccepted) throw new Error('请先确认使用内置模型。');
  const bundle = ctx.agents.builtinBundle;
  const create = ctx.options.createBuiltinWorker;
  if (!bundle && !create) throw new Error('内置导演组件不可用。');
  const registry = new ProviderRegistry(
    {
      builtinProviders: ctx.preferences.builtinProviders,
      builtinDirector: ctx.preferences.builtinDirector,
    },
    bundle?.catalog,
  );
  registry.configure('model', target.slice('builtin:'.length));
  const model = registry.main;
  return {
    label: model.accountName + ' / ' + model.name,
    run: (input: AssistantInput) => {
      const worker =
        create?.(() => {}) ?? new BuiltinWorkerHost(bundle ? { entryPath: bundle.entryPath } : {});
      return runBuiltinAssistant(input, worker, model.config);
    },
  };
}

type Execution = {
  input: AssistantInput;
  run: ReturnType<typeof resolveTarget>['run'];
  clean: (s: string) => string;
  cancel: AbortController;
};

async function execute(
  ctx: WorkbenchHostContext,
  work: OpenWork,
  conversationId: string,
  job: Execution,
) {
  const { id, signal } = job.input;
  let status: Exclude<AssistantTask['status'], 'running'> = 'failed';
  let result = '';
  try {
    const text = await job.run(job.input);
    signal.throwIfAborted();
    result = job.clean(text.trim());
    if (result) status = 'completed';
  } catch {
    // 适配器可能在报错里返回请求地址、鉴权头或命令参数，历史只记录固定状态。
    if (job.cancel.signal.aborted || work.media.signal.aborted || ctx.shutdown.signal.aborted)
      status = 'interrupted';
  }
  try {
    work.editor.repo.index.assistants.finish(id, status, result);
  } finally {
    work.assistantRuns?.delete(conversationId);
    notifyWork(ctx, work);
  }
}

function checkScope(current: OpenWork, req: Start | Stop) {
  if (
    req.workId !== current.workId ||
    req.conversationId !== current.editor.log.state.activeConversationId
  )
    throw new Error('作品或对话已切换，请重新选择智能体。');
}

/** 追问必须接在当前协作的最新回合。中断、错误和兄弟会话不能进入模型上下文。 */
function conversationInput(work: OpenWork, req: Start, id: string) {
  if (req.type === 'start_assistant') return { threadId: id, target: req.target, text: req.task };
  const history = work.editor.repo.index.assistants.list(req.conversationId);
  const previous = history.find((t) => t.id === req.previousId);
  if (!previous?.threadId || !previous.target) throw new Error('找不到原协作模型，请重新点名。');
  const { threadId, target } = previous;
  const turns = history.filter((t) => t.threadId === threadId);
  if (turns.at(-1)?.id !== req.previousId || turns.some((t) => t.target !== target))
    throw new Error('这段协作已有新回复，请查看后重试。');
  // 两种通道均以独立会话运行，用同一份无工具、无思考的纯文字上下文重建对话。
  const exchanges = turns
    .filter((t) => t.status === 'completed')
    .map((t) => ({ 用户: t.task, 回复: t.result }));
  const text = exchanges.length
    ? '以下是本段协作的历史对话（JSON）\n' +
      JSON.stringify(exchanges) +
      '\n\n用户本次要求\n' +
      req.task
    : req.task;
  return { threadId, target, text };
}

/** 流式草稿只供当前任务预览。合并连续增量，结束或停止后不再广播。 */
function progressFor(
  ctx: WorkbenchHostContext,
  work: OpenWork,
  conversationId: string,
  job: Pick<Execution, 'clean'> & { id: string },
) {
  let last = 0;
  return (text: string) => {
    const run = work.assistantRuns?.get(conversationId);
    if (run?.id !== job.id || run.cancel.signal.aborted || Date.now() - last < 100) return;
    last = Date.now();
    run.text = job.clean(text);
    notifyWork(ctx, work);
  };
}

/** 单次委派不占用导演的发送队列。先持久化再启动，任务结果始终属于发起对话。 */
export function startAssistant(ctx: WorkbenchHostContext, work: OpenWork, req: Start) {
  checkScope(work, req);
  const id = randomUUID();
  const { target, threadId, text } = conversationInput(work, req, id);
  const { label, run } = resolveTarget(ctx, target);
  const clean = createRedactor(ctx.preferences, ctx.redact).text;
  const log = work.editor.log;
  const runs = (work.assistantRuns ??= new Map());
  if (req.conversationId && runs.has(req.conversationId))
    throw new Error('本对话已有协作任务，请先停止或等它完成。');
  const task = clean(req.task);
  const cancel = new AbortController();
  const signal = AbortSignal.any([
    cancel.signal,
    work.media.signal,
    ctx.shutdown.signal,
    AbortSignal.timeout(600000),
  ]);
  const conversationId = log.beginAssistant({
    id,
    threadId,
    target,
    startedAt: Date.now(),
    label: clean(label),
    task,
    anchor: log.state.messages.at(-1)?.id ?? null,
    status: 'running',
    result: '',
  });
  const progress = progressFor(ctx, work, conversationId, { id, clean });
  const done = Promise.resolve().then(() =>
    execute(ctx, work, conversationId, {
      input: { id, task: clean(text), signal, progress },
      run,
      clean,
      cancel,
    }),
  );
  runs.set(conversationId, { id, text: '', cancel, done });
  notifyWork(ctx, work);
  return done;
}

export function stopAssistant(_ctx: WorkbenchHostContext, current: OpenWork, req: Stop) {
  checkScope(current, req);
  const active = req.conversationId ? current.assistantRuns?.get(req.conversationId) : undefined;
  if (!active || active.id !== req.taskId) throw new Error('协作任务已结束。');
  active.cancel.abort();
  return active.done;
}

/** 删除对话和清空历史先停止该任务，防止清空后迟到的输出重新入库。 */
export async function releaseAssistant(work: OpenWork, id: string | undefined) {
  const active = id ? work.assistantRuns?.get(id) : undefined;
  active?.cancel.abort();
  await active?.done;
}
