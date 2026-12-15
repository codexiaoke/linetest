import {
  VlogMontageClipInputSchema,
  type AssetUnderstanding,
  type TickRange,
  type Track,
  type VlogMontageOptions,
  type VlogMontagePreview,
  type VlogMontagePreviewClip,
  type VlogMontageRole,
  type WorkDocument,
} from '@linetest/contracts';
import {
  allocateBeats,
  BEATS_PER_ROLE,
  defaultRole,
  entryTransitionKind,
  fileBasename,
  fitBeatSlot,
  longestUsableWindow,
  pickBestSourceRange,
  rangeDuration,
  resolveSourceWindow,
  TRANSITION_LENGTHS,
  type BeatGrid,
  type ShotTransition,
  type VlogMontageAnalysisInput,
} from './vlog-montage-beats.js';
import { planVlogOverlays } from './vlog-montage-overlays.js';

type ParsedVlogClipSpec = ReturnType<typeof VlogMontageClipInputSchema.parse>;

interface UsableShot {
  item: VlogMontageAnalysisInput['clips'][number];
  spec: ParsedVlogClipSpec;
  window: TickRange;
  candidates: AssetUnderstanding['shots'] | undefined;
}

function collectExplicitQualityWarnings(
  assetId: string,
  bounds: TickRange,
  shots: AssetUnderstanding['shots'] | undefined,
  warnings: NonNullable<VlogMontagePreview['qualityWarnings']>,
): void {
  // 导演指定的入出点优先。只提醒实际相交的部分，首尾相接不算重叠。
  for (const shot of shots ?? []) {
    if (!shot.quality?.issues.includes('unusable')) continue;
    const startTick = Math.max(bounds.startTick, shot.startTick);
    const endTick = Math.min(bounds.endTick, shot.endTick);
    if (startTick < endTick) {
      warnings.push({
        assetId,
        sourceRange: { startTick, endTick },
        issues: shot.quality.issues,
      });
    }
  }
}

function collectUsableShots(work: WorkDocument, input: VlogMontageAnalysisInput) {
  const qualityWarnings: NonNullable<VlogMontagePreview['qualityWarnings']> = [];
  const usable: UsableShot[] = input.clips.flatMap((item) => {
    const spec = VlogMontageClipInputSchema.parse(item.spec);
    const bounds = resolveSourceWindow(work, item);
    const shots = item.understanding?.shots;
    if (spec.sourceRange) {
      collectExplicitQualityWarnings(spec.assetId, bounds, shots, qualityWarnings);
      return [{ item, spec, window: bounds, candidates: undefined }];
    }
    const window = longestUsableWindow(bounds, shots);
    const candidates = shots?.filter(
      (s) => s.startTick >= bounds.startTick && s.endTick <= bounds.endTick,
    );
    return window ? [{ item, spec, window, candidates }] : [];
  });
  if (!usable.length) throw new Error('所选视频区间全部为疑似废片，没有可用镜头');
  return { usable, qualityWarnings };
}

function resolveTargetPairs(grid: BeatGrid, target: number | undefined): number | undefined {
  if (target === undefined) return undefined;
  const pairs = Math.floor(grid.indexAt(target) / 2);
  return target - grid.at(pairs * 2) <= grid.at(pairs * 2 + 2) - target ? pairs : pairs + 1;
}

function buildEntryTransition(
  prev: VlogMontagePreviewClip | undefined,
  step: {
    index: number;
    spec: ParsedVlogClipSpec;
    role: VlogMontageRole;
    ticks: number;
    transitionStyle: VlogMontageOptions['transitionStyle'];
    nextPanLeft: boolean;
  },
): { transition?: ShotTransition; nextPanLeft: boolean } {
  if (!prev) return { nextPanLeft: step.nextPanLeft };
  const kind =
    step.spec.transitionKind ??
    entryTransitionKind(step.transitionStyle, step.role, prev.role, step.index);
  let desired = TRANSITION_LENGTHS[kind] ?? 21_000;
  if (!step.spec.transitionKind && step.role === 'climax' && step.transitionStyle !== 'clean') {
    desired = step.transitionStyle === 'cinema' ? 33_000 : 30_000;
  }
  const durationTicks = Math.min(
    desired,
    Math.floor(Math.min(rangeDuration(prev.timelineRange), step.ticks) / 3),
  );
  if (kind === 'cut' || durationTicks < (step.spec.transitionKind ? 1 : 3_000)) {
    return { nextPanLeft: step.nextPanLeft };
  }
  const transition: ShotTransition = { toIndex: step.index, kind, durationTicks };
  if (kind === 'whip_pan') {
    transition.direction = step.nextPanLeft ? 'left' : 'right';
    return { transition, nextPanLeft: !step.nextPanLeft };
  }
  return { transition, nextPanLeft: step.nextPanLeft };
}

export function planVlogShots(
  work: WorkDocument,
  input: VlogMontageAnalysisInput,
  grid: BeatGrid,
  startTick: number,
) {
  const { options } = input;
  const { usable, qualityWarnings } = collectUsableShots(work, input);
  // 先移除没有可用区间的素材，再排首尾角色、节拍与包装，保持下标一致。
  const shots = usable.map((shot, index) => ({
    ...shot,
    role: shot.spec.role ?? defaultRole(index, usable.length),
  }));
  const beats = allocateBeats(
    shots.map(({ role }) => BEATS_PER_ROLE[options.pace][role]),
    resolveTargetPairs(grid, options.targetDurationTicks),
  );
  const clips: VlogMontagePreviewClip[] = [];
  const transitions: ShotTransition[] = [];
  let nextPanLeft = true;
  let elapsed = 0;

  for (const [index, { item, spec, role, window, candidates }] of shots.entries()) {
    const ticks = fitBeatSlot(grid, {
      elapsed,
      wanted: beats[index] ?? 2,
      available: rangeDuration(window),
      speed: spec.speed,
    });
    const needed = Math.min(rangeDuration(window), Math.max(1, Math.round(ticks * spec.speed)));
    const sourceRange = spec.sourceRange ?? pickBestSourceRange(window, needed, candidates);
    const built = buildEntryTransition(clips.at(-1), {
      index,
      spec,
      role,
      ticks,
      transitionStyle: options.transitionStyle,
      nextPanLeft,
    });
    nextPanLeft = built.nextPanLeft;
    if (built.transition) transitions.push(built.transition);

    clips.push({
      index,
      assetId: spec.assetId,
      title: spec.title ?? fileBasename(item.asset.location.path),
      role,
      sourceRange,
      timelineRange: { startTick: startTick + elapsed, endTick: startTick + elapsed + ticks },
      speed: spec.speed,
      colorGrade: spec.colorGrade === undefined ? options.colorGrade : spec.colorGrade,
      gentleZoom: spec.gentleZoom ?? (options.gentleMotion && spec.speed >= 0.9 && index % 2 === 0),
      transitionKind: built.transition?.kind ?? null,
      ...(spec.locationStamp && { locationLabel: spec.locationStamp.location }),
    });
    elapsed += ticks;
  }
  const overlays = planVlogOverlays(options, clips, shots, transitions);
  return { clips, transitions, elapsed, overlays, qualityWarnings };
}

export interface ChooseVlogTracksInput {
  work: WorkDocument;
  main: Track;
  ranges: ReadonlyMap<string, TickRange>;
  window: TickRange;
  options: VlogMontageOptions;
  musicEnabled: boolean;
}

/** 占轨使用锚点展开后的绝对区间。指定轨道优先预留，自动分轨仅从剩余空位选择。 */
export function chooseVlogTracks(input: ChooseVlogTracksInput) {
  const { work, main, ranges, window, options, musicEnabled } = input;
  const overlaps = (track: Track) =>
    track.clips.filter((c) => {
      const r = ranges.get(c.id) ?? c.range;
      return r.startTick < window.endTick && r.endTick > window.startTick;
    });
  const requireFree = (track: Track) => {
    const occupied = overlaps(track);
    if (occupied.some((c) => c.locks.locked || c.locks.elementIds.length)) {
      throw new Error(track.title + '目标区间有定稿片段');
    }
    if (occupied.length) throw new Error(track.title + '目标区间已有片段');
    return track;
  };
  requireFree(main);
  const audioTracks = work.tracks.filter((t) => t.kind === 'audio');
  const explicitAudio = (id?: string) => {
    if (id === undefined) return;
    const track = audioTracks.find((t) => t.id === id);
    if (!track) throw new Error('找不到指定的音频轨道');
    return requireFree(track);
  };
  const requestedMusic = explicitAudio(options.audioTrackId);
  const requestedOcean = explicitAudio(options.ambienceTrackId);
  if (
    musicEnabled &&
    options.includeOceanAmbience &&
    requestedMusic &&
    requestedMusic === requestedOcean
  ) {
    throw new Error('背景音乐和海浪需要不同的音频轨道');
  }
  const free = audioTracks.filter((t) => !overlaps(t).length);
  const musicTrack = musicEnabled
    ? (requestedMusic ?? free.find((t) => !options.includeOceanAmbience || t !== requestedOcean))
    : undefined;
  const oceanTrack = requestedOcean ?? free.find((t) => t !== musicTrack);
  return { musicTrack, oceanTrack };
}
