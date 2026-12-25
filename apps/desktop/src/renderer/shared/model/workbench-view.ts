import {
  TICKS_PER_SECOND,
  type DesktopRequest,
  type AspectRatio,
  type Transform,
  type ProvenanceSpec,
  type RationalFps,
  type WorkbenchSnapshot,
  type WorkCommand,
} from '@linetest/contracts';

/** 已打开作品的只读投影，正式与试看共享渲染入口。 */
export type WorkView = Exclude<WorkbenchSnapshot['view'], { status: 'empty' }>;
export type TrackView = WorkView['work']['tracks'][number];
export type ClipView = TrackView['clips'][number];
export type Timing = WorkView['timeline']['clips'][number];
/** 仅在窗口内跟随新建请求。切换作品卸载表单后，窗口负责保留未发出的原文。 */
export interface CreationDraft {
  initialPrompt: string;
  formDetached: AbortSignal;
}
/** 打开类请求仅在实际打开时成功，供表单和定位弹窗决定是否关闭。 */
export type Send = (request: DesktopRequest, creation?: CreationDraft) => Promise<boolean>;
export function command(command: WorkCommand): DesktopRequest {
  return { type: 'command', command };
}
/** 整批命令在主进程原子校验并形成单步撤销记录。 */
export function commands(list: WorkCommand[]): DesktopRequest {
  return { type: 'commands', commands: list };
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
/** 素材卡按整秒显示时长，监看和时间轴仍用精确时间码。 */
export function assetDuration(ticks: number) {
  const seconds = Math.floor(ticks / TICKS_PER_SECOND);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const prefix = hours ? hours + ':' + String(minutes % 60).padStart(2, '0') : String(minutes);
  return prefix + ':' + String(seconds % 60).padStart(2, '0');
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
/** 面向读者的分秒时间戳（如 00:05），精确毫秒保留给提示或导出。 */
export function clockTime(tick: number) {
  const totalSeconds = Math.max(0, Math.floor(tick / TICKS_PER_SECOND));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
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
  slide: '滑动',
  zoom_dissolve: '缩放溶解',
  dip_black: '黑场过渡',
  dip_white: '白场过渡',
  light_leak: '胶片漏光',
  whip_pan: '甩镜模糊',
  blur_dissolve: '虚化溶解',
  film_flash: '快门闪光',
  zoom_through: '穿屏推进',
  coarse_cut: '像素粗切',
  split_seam: '中缝劈开',
  moving_bands: '百叶错峰',
} as const;
export function setTransform(clipId: string, aspectRatio: AspectRatio, transform: Transform) {
  return command({ type: 'set_transform', clipId, aspectRatio, transform });
}

/** 将片段出处格式化为可定位的文件、行号或来源。 */
export function sourceText(src: ProvenanceSpec['source']) {
  switch (src.kind) {
    case 'code':
      return src.file + ' · L' + src.startLine + '–' + src.endLine;
    case 'data':
      return [src.file, src.sheet, src.range].filter(Boolean).join(' · ');
    case 'asset':
      return [src.assetId, src.origin].filter(Boolean).join(' · ');
    case 'screenshot':
      return src.origin;
  }
}
