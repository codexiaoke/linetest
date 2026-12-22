import {
  DesktopRequestSchema,
  isOpenRequest,
  PROMPT_TARGET_CHANGED,
  type OpenResult,
} from '@linetest/contracts';
import type { HostRequest, OpenWork, WorkbenchHostContext, WorkSwitchRequest } from '../types.js';
import { cancelBackgroundWork, switchWork } from '../work-lifecycle.js';
import { builtinProviderHandlers } from './builtin-provider-handlers.js';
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
import { workRequestHandlers } from './work-handlers.js';
import { templateAppHandlers, templateWorkHandlers } from './template-handlers.js';

/** 自行决定是否入队或无需等待当前作品生命周期的顶层请求。 */
const LIFECYCLE_HANDLERS = {
  cancel_background_work: cancelBackgroundWork,
  ...courseLifecycleHandlers,
  ...mediaLifecycleHandlers,
  ...agentLifecycleHandlers,
  ...speechLifecycleHandlers,
  ...settingsLifecycleHandlers,
};

/** 不依赖打开作品、在生命周期队列空闲后直接执行的应用级请求。 */
const APP_HANDLERS = {
  ...templateAppHandlers,
  ...builtinProviderHandlers,
  ...settingsAppHandlers,
  ...speechAppHandlers,
  ...courseAppHandlers,
  ...agentAppHandlers,
};

/** 作用于当前打开作品的请求；作品需重新打开时一律拒绝（取消拍摄除外）。 */
const WORK_HANDLERS = {
  ...templateWorkHandlers,
  ...workRequestHandlers,
  ...mediaWorkHandlers,
  ...speechWorkHandlers,
  ...exportWorkHandlers,
  ...agentWorkHandlers,
};

type LifecycleKey = keyof typeof LIFECYCLE_HANDLERS;
type AppKey = keyof typeof APP_HANDLERS;
type WorkKey = keyof typeof WORK_HANDLERS;
type RegisteredKey = WorkSwitchRequest['type'] | LifecycleKey | AppKey | WorkKey;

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

/** 必须在排队的切换结束后核对首句，且不能把本机目录作为导演参数传出。 */
function checkWorkTarget(current: OpenWork | undefined, req: HostRequest) {
  if (req.type !== 'send_prompt' || !req.expectedWork) return req;
  const { expectedWork, ...prompt } = req;
  if (
    current?.workDirectory !== expectedWork.workDirectory ||
    current.workId !== expectedWork.workId
  )
    throw new Error(PROMPT_TARGET_CHANGED);
  return prompt;
}

/** 打开结果只从切换流程返回，其他处理器的内部返回值不向窗口透传。 */
export async function dispatchHostRequest(
  ctx: WorkbenchHostContext,
  raw: unknown,
): Promise<OpenResult | void> {
  const req = DesktopRequestSchema.parse(raw);
  if (ctx.closed) throw new Error('工作台已关闭');
  if (isOpenRequest(req)) return (await switchWork(ctx, req)) ?? { opened: false };
  if (req.type === 'close_work' || req.type === 'close_course') {
    await switchWork(ctx, req);
    return;
  }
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
  const workRequest = checkWorkTarget(current, req);
  if (!current) throw new Error('请先打开作品');
  if (req.type !== 'cancel_capture' && current.editor.repo.requiresReopen) {
    throw new Error('请重新打开作品以恢复磁盘状态');
  }
  await invokeWork(ctx, current, workRequest);
}
