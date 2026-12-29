import { randomUUID } from 'node:crypto';
import {
  BuiltinDirectorToolSchemas,
  type SubagentReadOnlyVideoToolName,
  type SubagentRole,
} from '@linetest/contracts';
import type {
  SubagentLiveProgress,
  SubagentReadOnlyExecutor,
} from '../../agent/orchestration/index.js';
import { createRedactor } from '../../agent/builtin/engine/index.js';
import type { OpenWork, WorkbenchHostContext } from '../types.js';
import type { LiveSubagentRun } from '../work-runtime-pool.js';
import { notifyWork } from '../work-resources.js';
import type { ResolvedSubagentTarget } from './capabilities.js';
import type { prepareRecheck } from './film-recheck.js';
import { scheduleParentWake } from './subagent-wake.js';

export type ReadOnlyVideoToolCall = (
  name: SubagentReadOnlyVideoToolName,
  input: unknown,
  signal: AbortSignal,
  exposeLocalPaths?: boolean,
) => Promise<unknown>;

const MAX_CONCURRENT_SUBAGENTS = 6;
const SUBAGENT_TIMEOUT_MS = 600_000;

/** 组装子智能体只读工具执行器：视频作品工具走宿主只读边界，联网工具受全局设置开关约束。 */
export function buildSubagentExecutor(
  ctx: WorkbenchHostContext,
  callReadOnlyTool: ReadOnlyVideoToolCall,
  exposeLocalPaths = false,
): SubagentReadOnlyExecutor {
  return {
    webEnabled: ctx.preferences.webResearch.enabled,
    callVideoTool: (name, input, signal) => callReadOnlyTool(name, input, signal, exposeLocalPaths),
    callWebTool: (name, input, signal) => {
      if (ctx.closed) throw new Error('工作台已关闭');
      return name === 'web_search'
        ? ctx.webResearch.search(BuiltinDirectorToolSchemas.web_search.input.parse(input), signal)
        : ctx.webResearch.fetch(BuiltinDirectorToolSchemas.web_fetch.input.parse(input), signal);
    },
  };
}

export interface LaunchSubagentParams {
  readonly ctx: WorkbenchHostContext;
  readonly work: OpenWork;
  readonly conversationId: string;
  readonly threadId: string;
  readonly resolved: ResolvedSubagentTarget;
  readonly displayTask: string;
  readonly recheck?: ReturnType<typeof prepareRecheck> | undefined;
  readonly promptText: string;
  readonly title: string;
  readonly role?: SubagentRole | undefined;
  readonly origin: 'delegated' | 'user';
  readonly wakePolicy: LiveSubagentRun['wakePolicy'];
  readonly executor: SubagentReadOnlyExecutor;
}

type RunOutcome = { status: 'completed' | 'failed' | 'interrupted'; result: string };

async function runAndPersistSubagent(params: {
  ctx: WorkbenchHostContext;
  work: OpenWork;
  run: LiveSubagentRun;
  resolved: ResolvedSubagentTarget;
  promptText: string;
  role?: SubagentRole | undefined;
  recheck: LaunchSubagentParams['recheck'];
  signal: AbortSignal;
  clean: (text: string) => string;
  onProgress: (update: SubagentLiveProgress) => void;
  executor: SubagentReadOnlyExecutor;
}): Promise<RunOutcome> {
  const { ctx, work, run, resolved, promptText, role, signal, clean, onProgress, executor } =
    params;
  let status: RunOutcome['status'] = 'failed';
  let result = '';
  let items = run.items;
  try {
    const output = await resolved.run(
      {
        id: run.id,
        task: clean(promptText),
        role,
        signal,
        clean,
        onProgress,
        ...(params.recheck && { onPreview: params.recheck.observe }),
        // 两类通道都直接收到当前生效的审片技能，复查不需要再读创作对话。
        ...(role === 'review' && { reviewSkill: clean(ctx.skills.readSkill('film-review')) }),
      },
      executor,
    );
    signal.throwIfAborted();
    result = clean(output.text.trim());
    items = output.items;
    if (result) {
      const notice = params.recheck?.notice();
      if (notice) result = notice + '\n' + result;
      status = 'completed';
    }
  } catch {
    if (run.cancel.signal.aborted || work.media.signal.aborted || ctx.shutdown.signal.aborted) {
      status = 'interrupted';
    }
  }
  try {
    work.editor.repo.index.assistants.finish(run.id, status, result, items);
  } finally {
    work.assistantRuns?.delete(run.id);
    notifyWork(ctx, work);
    if (
      run.origin === 'delegated' &&
      run.wakePolicy === 'always' &&
      work.subagentDelivery?.get(run.id) === 'pending'
    ) {
      scheduleParentWake(ctx, work, run.conversationId);
    }
  }
  return { status, result };
}

function createProgressForwarder(
  ctx: WorkbenchHostContext,
  work: OpenWork,
  runs: Map<string, LiveSubagentRun>,
  run: LiveSubagentRun,
) {
  let lastNotify = 0;
  return (update: SubagentLiveProgress) => {
    if (run.cancel.signal.aborted || !runs.has(run.id)) return;
    run.text = update.text;
    run.progress = update.progress;
    run.items = update.items;
    if (Date.now() - lastNotify < 100) return;
    lastNotify = Date.now();
    notifyWork(ctx, work);
  };
}

/** 登记并后台启动单个只读子智能体，受单作品并发上限与作品/应用退出信号约束。 */
export function launchSubagent(params: LaunchSubagentParams): LiveSubagentRun {
  const { ctx, work, conversationId, threadId, resolved, origin, wakePolicy, executor } = params;
  const runs = (work.assistantRuns ??= new Map());
  if (runs.size >= MAX_CONCURRENT_SUBAGENTS) {
    throw new Error(
      `同时运行的子智能体已达上限（${MAX_CONCURRENT_SUBAGENTS} 个），请稍候或停止部分任务`,
    );
  }
  const id = randomUUID();
  const clean = createRedactor(ctx.preferences, ctx.redact).text;
  const cleanTitle = clean(params.title);
  const cleanLabel = clean(resolved.label);
  const parentTurnId =
    origin === 'delegated' ? work.editor.log.activeTurnId(conversationId) : undefined;
  work.editor.log.recordAssistantTask(conversationId, {
    id,
    threadId,
    target: resolved.target,
    agentId: resolved.agentId,
    title: cleanTitle,
    ...(params.role ? { role: params.role } : {}),
    origin,
    ...(parentTurnId ? { parentTurnId } : {}),
    startedAt: Date.now(),
    label: cleanLabel,
    task: clean(params.displayTask),
    anchor: work.editor.log.state.messages.at(-1)?.id ?? null,
    status: 'running',
    result: '',
  });
  if (origin === 'delegated') (work.subagentDelivery ??= new Map()).set(id, 'pending');
  const cancel = new AbortController();
  const signal = AbortSignal.any([
    cancel.signal,
    work.media.signal,
    ctx.shutdown.signal,
    AbortSignal.timeout(SUBAGENT_TIMEOUT_MS),
  ]);
  let resolveDone: (value: RunOutcome) => void = () => {};
  const done = new Promise<RunOutcome>((resolve) => {
    resolveDone = resolve;
  });
  const run: LiveSubagentRun = {
    id,
    threadId,
    conversationId,
    title: cleanTitle,
    label: cleanLabel,
    target: resolved.target,
    agentId: resolved.agentId,
    origin,
    text: '',
    progress: '',
    items: [],
    wakePolicy,
    cancel,
    done,
  };
  const onProgress = createProgressForwarder(ctx, work, runs, run);
  runs.set(id, run);
  notifyWork(ctx, work);
  void Promise.resolve()
    .then(() =>
      runAndPersistSubagent({
        ctx,
        work,
        run,
        resolved,
        promptText: params.promptText,
        recheck: params.recheck,
        role: params.role,
        signal,
        clean,
        onProgress,
        executor,
      }),
    )
    .then(resolveDone);
  return run;
}
