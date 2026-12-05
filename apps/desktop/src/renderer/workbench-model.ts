import {
  TICKS_PER_SECOND,
  type DesktopRequest,
  type AspectRatio,
  type Transform,
  type RationalFps,
  type WorkbenchSnapshot,
  type WorkCommand,
} from '@linetest/contracts';

/** 已打开作品的只读投影，正式与试看共享渲染入口。 */
export type WorkView = Exclude<WorkbenchSnapshot['view'], { status: 'empty' }>;
export type TrackView = WorkView['work']['tracks'][number];
export type ClipView = TrackView['clips'][number];
export type Timing = WorkView['timeline']['clips'][number];
/** 请求由宿主执行，失败提示由入口统一展示；结果供表单决定是否清空草稿。 */
export type Send = (request: DesktopRequest) => Promise<boolean>;
export function command(command: WorkCommand): DesktopRequest {
  return { type: 'command', command };
}
export function activeTake(clip: ClipView) {
  return clip.takes.find((t) => t.id === clip.activeTakeId);
}
export function frameTick(frame: number, fps: RationalFps) {
  const n = BigInt(fps.numerator);
  return Number((BigInt(frame) * BigInt(TICKS_PER_SECOND) * BigInt(fps.denominator) + n - 1n) / n);
}
export function tickFrame(tick: number, fps: RationalFps) {
  return Number(
    (BigInt(Math.max(0, Math.round(tick))) * BigInt(fps.numerator)) /
      (BigInt(TICKS_PER_SECOND) * BigInt(fps.denominator)),
  );
}
export function timecode(tick: number) {
  const ms = Math.floor((tick * 1000) / TICKS_PER_SECOND);
  return (
    String(Math.floor(ms / 60000)).padStart(2, '0') +
    ':' +
    String(Math.floor(ms / 1000) % 60).padStart(2, '0') +
    '.' +
    String(ms % 1000).padStart(3, '0')
  );
}
export function viewport(aspectRatio: WorkView['work']['aspectRatio']) {
  const portrait = aspectRatio === '9:16';
  return { aspectRatio, widthPx: portrait ? 1080 : 1920, heightPx: portrait ? 1920 : 1080 };
}
export function markers(clip: ClipView) {
  const payload = activeTake(clip)?.payload;
  return [
    ...clip.cues.map((c) => ({ id: c.id, text: c.label, tick: c.atTick })),
    ...(payload?.kind === 'narration'
      ? payload.words.map((w) => ({ id: w.id, text: w.text, tick: w.startTick }))
      : []),
  ];
}
export const TRANSITIONS = {
  cut: '硬切',
  fade: '叠化',
  wipe: '擦除',
  push: '推进',
  semantic_morph: '语义变形',
  slide: '滑入',
} as const;
export type GestureMode = 'move' | 'left' | 'right';
/** 根据解析后的绝对区间计算手势终点，词或切点只在吸附半径内生效。 */
export function gestureCommand(
  mode: GestureMode,
  timing: Timing,
  deltaTicks: number,
  targets: readonly number[],
  tolerance: number,
  trackId = timing.trackId,
): WorkCommand {
  const { startTick, endTick } = timing.range;
  const proposed = (mode === 'right' ? endTick : startTick) + Math.round(deltaTicks);
  const nearest = targets.reduce<number | undefined>(
    (best, t) =>
      Math.abs(t - proposed) <= tolerance &&
      (best === undefined || Math.abs(t - proposed) < Math.abs(best - proposed))
        ? t
        : best,
    undefined,
  );
  const value = Math.max(0, nearest ?? proposed);
  if (mode === 'move')
    return { type: 'move_clip', clipId: timing.clipId, trackId, startTick: value };
  // 修剪只保留原窗口内的内容，避免扩展已裁掉的词、效果或源帧。
  const range =
    mode === 'left'
      ? { startTick: Math.min(endTick - 1, Math.max(startTick, value)), endTick }
      : { startTick, endTick: Math.max(startTick + 1, Math.min(endTick, value)) };
  return { type: 'trim_clip', clipId: timing.clipId, range };
}

export function splitAt(clipId: string, atTick: number, newClipId: string) {
  return command({ type: 'split_clip', clipId, atTick, newClipId });
}
export function attachAnchor(clipId: string, targetClipId: string, cueId: string) {
  return command({ type: 'set_anchor', clipId, anchor: { targetClipId, cueId, offsetTicks: 0 } });
}
export function setTransform(clipId: string, aspectRatio: AspectRatio, transform: Transform) {
  return command({ type: 'set_transform', clipId, aspectRatio, transform });
}
