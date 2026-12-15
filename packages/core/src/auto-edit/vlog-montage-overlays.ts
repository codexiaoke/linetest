import type {
  TickRange,
  VlogMontageClipInput,
  VlogMontageOptions,
  VlogMontagePreview,
  VlogMontagePreviewClip,
} from '@linetest/contracts';
import {
  rangeDuration,
  type PlannedVlogOverlay,
  type PlannedVlogSfx,
  type ShotTransition,
} from './vlog-montage-beats.js';

function collectShotCaptions(
  spec: VlogMontageClipInput,
): Pick<PlannedVlogOverlay, 'templateId' | 'title' | 'props'>[] {
  const captions: Pick<PlannedVlogOverlay, 'templateId' | 'title' | 'props'>[] = [];
  if (spec.chapterCard) {
    captions.push({
      templateId: 'overlay_chapter_card',
      title: spec.chapterCard.title,
      props: { ...spec.chapterCard },
    });
  }
  if (spec.locationStamp) {
    captions.push({
      templateId: 'overlay_location_stamp',
      title: spec.locationStamp.location,
      props: { ...spec.locationStamp },
    });
  }
  if (spec.polaroidNote) {
    captions.push({
      templateId: 'overlay_polaroid_note',
      title: spec.polaroidNote.title,
      props: { ...spec.polaroidNote },
    });
  }
  return captions;
}

function resolveDecorationWindow(
  timelineRange: TickRange,
  inDuration: number,
  outDuration: number,
): TickRange | undefined {
  const { startTick, endTick } = timelineRange;
  const afterTransition = startTick + Math.ceil(inDuration / 2);
  let range: TickRange = {
    startTick: Math.max(startTick + 12_000, afterTransition),
    endTick: endTick - Math.max(outDuration, 18_000),
  };
  // 极短镜头可用入场转场之后的全部余量，仍在出场转场前撤下；不足 0.6 秒的装饰略过。
  if (rangeDuration(timelineRange) < 84_000 && rangeDuration(range) < 36_000) {
    range = { startTick: afterTransition, endTick: endTick - outDuration };
  }
  return rangeDuration(range) >= 36_000 ? range : undefined;
}

function appendClipOverlays(
  clip: VlogMontagePreviewClip,
  spec: VlogMontageClipInput,
  ctx: {
    options: VlogMontageOptions;
    entryByIndex: ReadonlyMap<number, number>;
    overlays: PlannedVlogOverlay[];
  },
): void {
  const { index, timelineRange } = clip;
  const inDuration = ctx.entryByIndex.get(index) ?? 0;
  const outDuration = ctx.entryByIndex.get(index + 1) ?? 0;
  const title = index === 0 ? ctx.options.openingTitle : undefined;
  if (title) {
    ctx.overlays.push({
      templateId: 'overlay_vlog_title',
      trackSlot: 'captions',
      range: {
        startTick: timelineRange.startTick + (rangeDuration(timelineRange) < 72_000 ? 0 : 24_000),
        endTick: Math.min(timelineRange.endTick - outDuration, timelineRange.startTick + 264_000),
      },
      title: title.title,
      props: { ...title },
    });
  }
  const range = resolveDecorationWindow(timelineRange, inDuration, outDuration);
  if (!range) return;
  if (spec.cameraRec) {
    ctx.overlays.push({
      templateId: 'overlay_camera_rec',
      trackSlot: 'frame',
      range,
      title: spec.cameraRec.cameraLabel ?? '取景框',
      props: { ...spec.cameraRec },
    });
  }
  if (title) return;
  const captions = collectShotCaptions(spec);
  const count = Math.min(captions.length, Math.floor(rangeDuration(range) / 36_000));
  for (const [i, caption] of captions.slice(0, count).entries()) {
    const boundary = (n: number) =>
      range.startTick + Math.floor((rangeDuration(range) * n) / count);
    ctx.overlays.push({
      ...caption,
      trackSlot: 'captions',
      range: { startTick: boundary(i), endTick: boundary(i + 1) },
    });
  }
}

export function planVlogOverlays(
  options: VlogMontageOptions,
  clips: VlogMontagePreviewClip[],
  specs: readonly { spec: VlogMontageClipInput }[],
  transitions: ShotTransition[],
): PlannedVlogOverlay[] {
  const overlays: PlannedVlogOverlay[] = [];
  const first = clips[0]?.timelineRange;
  const last = clips.at(-1)?.timelineRange;
  if (!first || !last) throw new Error('至少选择一个视频镜头');
  const entryByIndex = new Map(transitions.map((t) => [t.toIndex, t.durationTicks]));
  for (const clip of clips) {
    const spec = specs[clip.index]?.spec;
    if (spec) appendClipOverlays(clip, spec, { options, entryByIndex, overlays });
  }
  if (options.letterbox) {
    overlays.push({
      templateId: 'overlay_letterbox_caption',
      trackSlot: 'letterbox',
      range: { startTick: first.startTick, endTick: last.endTick },
      title: '宽银幕黑边',
      props: { ...options.letterbox },
    });
  }
  return overlays;
}

/** 按实际切点与便签入场排音，按时间顺序保留相隔至少两秒的重音。 */
export function planVlogSfx(
  summary: VlogMontagePreview,
  overlays: PlannedVlogOverlay[],
): PlannedVlogSfx[] {
  const candidates: PlannedVlogSfx[] = [];
  for (const { transitionKind, timelineRange } of summary.clips) {
    if (transitionKind === 'whip_pan' || transitionKind === 'film_flash') {
      candidates.push({
        sfxId: 'whoosh',
        label: '转场气流',
        atTick: Math.max(summary.startTick, timelineRange.startTick - 10_800),
        gainDb: transitionKind === 'whip_pan' ? -4 : -5,
      });
    }
  }
  for (const overlay of overlays) {
    if (overlay.templateId === 'overlay_polaroid_note') {
      candidates.push({
        sfxId: 'pop',
        label: '便签弹出',
        atTick: overlay.range.startTick,
        gainDb: -8,
      });
    }
  }
  const sfx: PlannedVlogSfx[] = [];
  for (const item of candidates.sort((a, b) => a.atTick - b.atTick)) {
    if (item.atTick - (sfx.at(-1)?.atTick ?? -Infinity) >= 120_000) sfx.push(item);
  }
  return sfx;
}
