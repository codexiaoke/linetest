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
      templateId: 'overlay_vlog_title',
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
  // 等入场转场结束再上装饰。出场窗口整体后移，撤下时只保留原来相对窗口起点的留白。
  const range = {
    startTick: startTick + Math.max(12_000, inDuration),
    endTick: endTick - Math.max(0, 18_000 - outDuration),
  };
  // 短镜头可用到切点，仍放不下 0.6 秒就略过，不能侵入入场转场。
  if (rangeDuration(timelineRange) < 84_000 && rangeDuration(range) < 36_000)
    range.endTick = endTick;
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
        endTick: Math.min(timelineRange.endTick, timelineRange.startTick + 264_000),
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

/** 气流起音始终比实际转场结束早 0.18 秒，便签音跟随入场；按时间顺序保留至少两秒的间隔。 */
export function planVlogSfx(
  summary: VlogMontagePreview,
  overlays: PlannedVlogOverlay[],
  transitions: readonly ShotTransition[],
): PlannedVlogSfx[] {
  const candidates: PlannedVlogSfx[] = [];
  for (const { kind, toIndex, durationTicks } of transitions) {
    const clip = summary.clips[toIndex];
    if (clip && (kind === 'whip_pan' || kind === 'film_flash')) {
      candidates.push({
        sfxId: 'whoosh',
        label: '转场气流',
        atTick: Math.max(summary.startTick, clip.timelineRange.startTick + durationTicks - 10_800),
        gainDb: kind === 'whip_pan' ? -4 : -5,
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
