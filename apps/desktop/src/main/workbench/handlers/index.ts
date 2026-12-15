import { DesktopRequestSchema } from '@linetest/contracts';
import type { HostRequest, OpenWork, WorkbenchHostContext } from '../types.js';
import { agentAppHandlers, agentLifecycleHandlers, agentWorkHandlers } from './agent-handlers.js';
import { courseAppHandlers, courseLifecycleHandlers } from './course-handlers.js';
import { exportWorkHandlers } from './export-handlers.js';
import { mediaLifecycleHandlers, mediaWorkHandlers } from './media-handlers.js';
import { settingsAppHandlers, settingsLifecycleHandlers } from './settings-handlers.js';
import {
  speechAppHandlers,
  speechLifecycleHandlers,
  speechWorkHandlers,
} from './speech-handlers.js';
import { workLifecycleHandlers, workRequestHandlers } from './work-handlers.js';

/** 内置导演运行时接入前明确拒绝请求，避免设置未写入却向调用方报告成功。 */
function unavailableBuiltinAction(): never {
  throw new Error('该内置导演能力尚未接通');
}

/** 自行决定是否入队或无需等待当前作品生命周期的顶层请求。 */
const LIFECYCLE_HANDLERS = {
  cancel_background_work: unavailableBuiltinAction,
  ...workLifecycleHandlers,
  ...courseLifecycleHandlers,
  ...mediaLifecycleHandlers,
  ...agentLifecycleHandlers,
  ...speechLifecycleHandlers,
  ...settingsLifecycleHandlers,
};

/** 不依赖打开作品、在生命周期队列空闲后直接执行的应用级请求。 */
const APP_HANDLERS = {
  save_builtin_provider: unavailableBuiltinAction,
  delete_builtin_provider: unavailableBuiltinAction,
  test_builtin_provider: unavailableBuiltinAction,
  fetch_builtin_provider_models: unavailableBuiltinAction,
  save_builtin_routing: unavailableBuiltinAction,
  save_web_research_config: unavailableBuiltinAction,
  ...settingsAppHandlers,
  ...speechAppHandlers,
  ...courseAppHandlers,
  ...agentAppHandlers,
};

/** 作用于当前打开作品的请求；作品需重新打开时一律拒绝（取消拍摄除外）。 */
const WORK_HANDLERS = {
  steer_prompt: unavailableBuiltinAction,
  compact_session: unavailableBuiltinAction,
  ...workRequestHandlers,
  ...mediaWorkHandlers,
  ...speechWorkHandlers,
  ...exportWorkHandlers,
  ...agentWorkHandlers,
};

type LifecycleKey = keyof typeof LIFECYCLE_HANDLERS;
type AppKey = keyof typeof APP_HANDLERS;
type WorkKey = keyof typeof WORK_HANDLERS;
type RegisteredKey = LifecycleKey | AppKey | WorkKey;

// 编译期完整性校验：保证 DesktopRequestSchema 定义的每一种请求类型均有唯一落点。
type MissingRequestType = Exclude<HostRequest['type'], RegisteredKey>;
const _assertExhaustive: MissingRequestType extends never ? true : never = true;
void _assertExhaustive;

function isLifecycleKey(type: HostRequest['type']): type is LifecycleKey {
  return Object.hasOwn(LIFECYCLE_HANDLERS, type);
}

function isAppKey(type: HostRequest['type']): type is AppKey {
  return Object.hasOwn(APP_HANDLERS, type);
}

function invokeLifecycle(ctx: WorkbenchHostContext, req: HostRequest): Promise<void> | void {
  const handler = LIFECYCLE_HANDLERS[req.type as LifecycleKey] as (
    hostCtx: WorkbenchHostContext,
    request: HostRequest,
  ) => Promise<void> | void;
  return handler(ctx, req);
}

function invokeApp(ctx: WorkbenchHostContext, req: HostRequest): Promise<void> | void {
  const handler = APP_HANDLERS[req.type as AppKey] as (
    hostCtx: WorkbenchHostContext,
    request: HostRequest,
  ) => Promise<void> | void;
  return handler(ctx, req);
}

function invokeWork(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  req: HostRequest,
): Promise<void> | void {
  const handler = WORK_HANDLERS[req.type as WorkKey] as (
    hostCtx: WorkbenchHostContext,
    opened: OpenWork,
    request: HostRequest,
  ) => Promise<void> | void;
  return handler(ctx, current, req);
}

/** 校验并按三类注册表分派桌面端工作台请求。 */
export async function dispatchHostRequest(ctx: WorkbenchHostContext, raw: unknown): Promise<void> {
  const req = DesktopRequestSchema.parse(raw);
  if (ctx.closed) throw new Error('工作台已关闭');
  if (isLifecycleKey(req.type)) {
    await invokeLifecycle(ctx, req);
    return;
  }
  await ctx.waitLifecycle();
  if (ctx.closed) throw new Error('工作台已关闭');
  if (isAppKey(req.type)) {
    await invokeApp(ctx, req);
    return;
  }
  const current = ctx.current;
  if (!current) throw new Error('请先打开作品');
  if (req.type !== 'cancel_capture' && current.editor.repo.requiresReopen) {
    throw new Error('请重新打开作品以恢复磁盘状态');
  }
  await invokeWork(ctx, current, req);
}
