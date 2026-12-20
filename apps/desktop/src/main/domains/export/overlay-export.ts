import {
  isContainerTemplateId,
  STAGE_TEMPLATE_IDS,
  type Clip,
  type WorkCut,
  type ExportPreset,
  type WorkDocument,
} from '@linetest/contracts';
import { resolveTimeline } from '@linetest/core';
import { containerLayout } from '@linetest/scene-runtime';
import { planCutExport } from './cut-export.js';

/** 固定高质量编码。按高清 ProRes 惯例以 BT.709 矩阵转换并写全三项色彩标记，避免剪辑软件自行猜测。 */
export const OVERLAY_ENCODER_ARGS = [
  '-c:v',
  'prores_ks',
  '-profile:v',
  '4444',
  '-qscale:v',
  '1',
  '-vf',
  // 命令行色彩参数只写入矩阵，三项标记须经 setparams 写进帧，编码器才会写入 ProRes 帧头。
  'scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
] as const;

/** 包装层沿用作品时钟，默认预设只提供分辨率，显式预设可以切换横竖画幅。 */
export function overlayPreset(work: WorkDocument, preset: ExportPreset, explicit: boolean) {
  const aspectRatio = explicit ? preset.aspectRatio : work.aspectRatio;
  const swap = aspectRatio !== preset.aspectRatio;
  return {
    ...preset,
    aspectRatio,
    widthPx: swap ? preset.heightPx : preset.widthPx,
    heightPx: swap ? preset.widthPx : preset.heightPx,
    fps: work.fps,
  };
}

function active(clip: Clip) {
  return clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
}

function matchesContainerSlot(clip: Clip, layout: ReturnType<typeof containerLayout>): boolean {
  return layout['16:9'].some((_, i) =>
    (['16:9', '9:16'] as const).every((ratio) => {
      const slot = layout[ratio][i];
      const rect = ratio === '16:9' ? clip.transform : clip.aspectOverrides[ratio];
      return (
        slot &&
        rect &&
        rect.fit === 'cover' &&
        rect.x === slot.x &&
        rect.y === slot.y &&
        rect.width === slot.width &&
        rect.height === slot.height
      );
    }),
  );
}

/** 容器只持久化两套槽位变换。按制卡时的上下层次、时间交集和槽位识别嵌入素材，保留独立贴图。 */
function containerMedia(work: WorkDocument, timeline: ReturnType<typeof resolveTimeline>) {
  const times = new Map(timeline.clips.map((t) => [t.clipId, t]));
  const layers = work.tracks.filter((t) => t.kind === 'overlay').flatMap((t) => t.clips);
  const hidden = new Set<string>();
  for (const [index, frame] of layers.entries()) {
    const p = active(frame);
    const time = times.get(frame.id);
    if (
      !time ||
      p?.kind !== 'custom_scene' ||
      !p.templateId ||
      !isContainerTemplateId(p.templateId)
    )
      continue;
    const layout = containerLayout(p.templateId, p.props);
    for (const clip of layers.slice(0, index)) {
      const t = times.get(clip.id);
      if (
        !t ||
        t.endFrame <= time.startFrame ||
        t.startFrame >= time.endFrame ||
        active(clip)?.kind !== 'media'
      )
        continue;
      if (matchesContainerSlot(clip, layout)) hidden.add(clip.id);
    }
  }
  return hidden;
}

interface OverlayClipCollector {
  readonly preset: ExportPreset;
  readonly hidden: ReadonlySet<string>;
  readonly visible: ReadonlySet<string>;
  readonly clipIds: Set<string>;
  readonly assetIds: Set<string>;
  readonly opaqueClipIds: Set<string>;
  customAssets: boolean;
}

function isOpaqueOverlayPayload(clip: Clip, p: ReturnType<typeof active>): boolean {
  if (!p || p.kind === 'narration') return false;
  if (p.kind === 'media' && p.stream === 'audio') return false;
  return !(p.kind === 'primitive_scene' && !p.objects.length && !clip.effects.length);
}

function recordOverlayPayload(
  clipId: string,
  p: NonNullable<ReturnType<typeof active>>,
  state: OverlayClipCollector,
): void {
  if (p.kind === 'media') state.assetIds.add(p.assetId);
  // 手写表面可以在 setup 中按 ID 读取登记图片和模型，内置模板不依赖原片。
  if (p.kind !== 'custom_scene') return;
  if (!p.templateId) state.customAssets = true;
  // 早期舞台模板直接铺满画布，未实现 measureElements，仍须告知创作者。
  if (STAGE_TEMPLATE_IDS.some((id) => id === p.templateId)) state.opaqueClipIds.add(clipId);
}

function isTransparent(clip: Clip, aspectRatio: ExportPreset['aspectRatio']) {
  const portrait = aspectRatio === '9:16' ? clip.aspectOverrides['9:16'] : undefined;
  return (portrait?.opacity ?? clip.transform?.opacity) === 0;
}

function includeOverlayClip(clip: Clip, state: OverlayClipCollector): boolean {
  if (state.hidden.has(clip.id) || !state.visible.has(clip.id)) return false;
  if (isTransparent(clip, state.preset.aspectRatio)) return false;
  const p = active(clip);
  if (!p || !isOpaqueOverlayPayload(clip, p)) return false;
  recordOverlayPayload(clip.id, p, state);
  state.clipIds.add(clip.id);
  return true;
}

// 与画面合成一致，静音不隐藏字幕，旁白只读取当前候选，副文可以单独成屏。
function subtitleClips(work: WorkDocument, narrationOnly: boolean) {
  return work.tracks
    .filter((t) => t.kind === 'voice' || t.kind === 'cue')
    .flatMap((t) => t.clips)
    .filter((clip) => {
      const p = active(clip);
      return p?.kind === 'narration'
        ? Boolean(p.text.trim() || p.secondaryText?.trim())
        : !narrationOnly && clip.cues.length > 0;
    });
}

/** 标准成片按编码帧率和精华版实际源帧窗判断，排除无采样帧和已隐藏的旁白字幕。 */
export function visibleNarrationClipIds(work: WorkDocument, preset: ExportPreset, cut?: WorkCut) {
  const { fps, aspectRatio } = preset;
  const windows = cut && planCutExport(cut, fps).frames;
  const timeline = resolveTimeline({ ...work, fps });
  const visible = new Set(
    timeline.clips
      .filter(
        ({ startFrame, endFrame }) =>
          endFrame > startFrame &&
          (!windows || windows.some((w) => w.startFrame < endFrame && startFrame < w.endFrame)),
      )
      .map((c) => c.clipId),
  );
  return subtitleClips(work, true)
    .filter((clip) => visible.has(clip.id) && !isTransparent(clip, aspectRatio))
    .map((clip) => clip.id);
}

/** 仅裁剪素材读取与可见图层。准备阶段仍用完整时间轴解析跨轨词锚、字幕避让和尾部空帧。 */
export function planOverlayExport(
  work: WorkDocument,
  preset: ExportPreset,
  includeSubtitles = false,
) {
  const timeline = resolveTimeline(work);
  const visible = new Set(
    timeline.clips.filter((t) => t.endFrame > t.startFrame).map((t) => t.clipId),
  );
  const state: OverlayClipCollector = {
    preset,
    hidden: containerMedia(work, timeline),
    visible,
    clipIds: new Set(),
    assetIds: new Set(),
    opaqueClipIds: new Set(),
    customAssets: false,
  };
  const tracks = work.tracks
    .filter((t) => t.kind === 'overlay')
    .map((track) => ({
      ...track,
      clips: track.clips.filter((clip) => includeOverlayClip(clip, state)),
    }));
  if (includeSubtitles) {
    for (const clip of subtitleClips(work, false))
      if (visible.has(clip.id)) state.clipIds.add(clip.id);
  }
  if (!state.clipIds.size)
    throw new Error('没有可导出的包装元素，请先添加叠加片段或选择包含已有字幕。');
  const assets = state.customAssets
    ? work.assets
    : work.assets.filter((asset) => state.assetIds.has(asset.id));
  const frames = timeline.clips.reduce((n, t) => Math.max(n, t.endFrame), 0);
  // 以 1080p30 每秒约 330 Mbit 作量级提示，实际大小取决于纹理与透明通道复杂度。
  const estimatedBytes = Math.ceil(
    (330_000_000 / 8) * (frames / 30) * ((preset.widthPx * preset.heightPx) / (1920 * 1080)),
  );
  return {
    timeline,
    sources: { ...work, tracks, assets },
    clipIds: state.clipIds,
    opaqueClipIds: state.opaqueClipIds,
    includeSubtitles,
    estimatedBytes,
  };
}

/** 每个导出任务独占可见片段集合及逐帧收集的不透明底板记录。 */
export type OverlayExport = ReturnType<typeof planOverlayExport>;
