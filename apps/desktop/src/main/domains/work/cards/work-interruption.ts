import type { WorkbenchSnapshot } from '@linetest/contracts';

/** 只提示离开作品时需要用户决定的工作。待审修改卡随会话保存，代理和分析在重开时自动检查并补做。 */
export function workInterruptionReasons({
  session,
  jobs,
  capture,
}: Pick<WorkbenchSnapshot, 'session' | 'jobs' | 'capture'>): string[] {
  const reasons: string[] = [];
  if (session.prompting) reasons.push('导演正在工作');
  const waiting = session.messages.some(({ items }) =>
    items.some(
      (item) =>
        (item.kind === 'permission' && item.response.status === 'pending') ||
        ((item.kind === 'user_request' || item.kind === 'clarification') &&
          item.status === 'pending'),
    ),
  );
  if (waiting) reasons.push('有等你确认的请求');
  let queued = false;
  for (const { kind, state } of jobs) {
    if (kind !== 'export') continue;
    if (state.status === 'running') reasons.push(`正在导出 ${Math.round(state.progress * 100)}%`);
    if (state.status === 'queued') queued = true;
  }
  if (queued) reasons.push('导出排队中');
  if (capture.status === 'countdown') reasons.push('即将开始录屏');
  if (capture.status === 'recording') reasons.push('正在录屏');
  return reasons;
}
