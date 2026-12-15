import type { WorkDocument } from '@linetest/contracts';
import { resolveTimeline } from '../timeline/timeline-resolver.js';
import { planAudioFollowEdits } from './narration-follow-audio.js';
import {
  hasExplicitSceneTiming,
  planOverlayFollowEdits,
  type MainPlacement,
  type TimelineClip,
} from './narration-follow-sync.js';
import { applyVisualSyncPlan } from './visual-sync-apply.js';
import { findMainOwner } from './visual-sync-bounds.js';
import { planMainRanges } from './visual-sync-ranges.js';
import {
  byStartTick,
  type ClampedMainClip,
  type OwnedVoice,
  type VisualSyncOptions,
  type VisualSyncPlan,
  type VoicePair,
} from './visual-sync-types.js';

export { POINT_SFX_MAX_DURATION_TICKS } from './narration-follow-audio.js';
export {
  MIN_MAIN_CLIP_DURATION_TICKS,
  type BeatsNeedRealignDetail,
  type ClampedMainClip,
  type VisualSyncOptions,
  type VisualSyncPlan,
} from './visual-sync-types.js';

function mapVoicesToMainClips(
  workBefore: WorkDocument,
  workAfter: WorkDocument,
  timelines: {
    before: readonly TimelineClip[];
    after: readonly TimelineClip[];
    orderedMain: readonly TimelineClip[];
  },
  affectedVoiceClipIds?: readonly string[],
) {
  const tracksAfter = new Map(workAfter.tracks.map(({ id, kind }) => [id, kind]));
  const voicesAfter = new Map(
    timelines.after
      .filter(({ trackId }) => tracksAfter.get(trackId) === 'voice')
      .map((clip) => [clip.clipId, clip]),
  );
  const affected = affectedVoiceClipIds && new Set(affectedVoiceClipIds);
  const voiceTrackIds = new Set(
    workBefore.tracks.filter(({ kind }) => kind === 'voice').map(({ id }) => id),
  );
  const ownedVoicesByMain = new Map<string, OwnedVoice[]>();
  const unownedVoices: VoicePair[] = [];
  const allVoicesByTrack = new Map<string, VoicePair[]>();

  for (const voice of timelines.before) {
    if (!voiceTrackIds.has(voice.trackId)) continue;
    const updated = voicesAfter.get(voice.clipId);
    if (!updated) continue;
    const trackList = allVoicesByTrack.get(updated.trackId);
    if (trackList) trackList.push({ before: voice, after: updated });
    else allVoicesByTrack.set(updated.trackId, [{ before: voice, after: updated }]);

    const owner = findMainOwner(voice.range, timelines.orderedMain);
    if (!owner) {
      unownedVoices.push({ before: voice, after: updated });
      continue;
    }
    const entry: OwnedVoice = {
      before: voice,
      after: updated,
      isAffected: !affected || affected.has(voice.clipId),
    };
    const list = ownedVoicesByMain.get(owner.clipId);
    if (list) list.push(entry);
    else ownedVoicesByMain.set(owner.clipId, [entry]);
  }
  return { ownedVoicesByMain, unownedVoices, allVoicesByTrack };
}

/** 合并带显式 beats/stages 且时长变化或受钳位的主画自定义场景，确保导演能核对所有需重对齐节拍的镜头。 */
function collectBeatsNeedRealign(
  workBefore: WorkDocument,
  orderedMain: readonly TimelineClip[],
  placements: readonly MainPlacement[],
  detail: {
    overlayBeatsNeedRealign: readonly string[];
    clampedMainClips: readonly ClampedMainClip[];
  },
): string[] {
  const beatsNeedRealignSet = new Set(detail.overlayBeatsNeedRealign);
  const clampedMainIds = new Set(detail.clampedMainClips.map(({ clipId }) => clipId));
  const beforeMainById = new Map(orderedMain.map((item) => [item.clipId, item]));
  const clipsById = new Map(
    workBefore.tracks.flatMap(({ clips }) => clips.map((clip) => [clip.id, clip] as const)),
  );
  for (const placement of placements) {
    const oldMain = beforeMainById.get(placement.clipId);
    const clip = clipsById.get(placement.clipId);
    if (!oldMain || !clip) continue;
    const payload = clip.takes.find(({ id }) => id === clip.activeTakeId)?.payload;
    if (payload?.kind !== 'custom_scene' || !hasExplicitSceneTiming(payload.props)) continue;
    const oldDur = oldMain.range.endTick - oldMain.range.startTick;
    const newDur = placement.range.endTick - placement.range.startTick;
    if (newDur !== oldDur || clampedMainIds.has(placement.clipId)) {
      beatsNeedRealignSet.add(placement.clipId);
    }
  }
  return [...beatsNeedRealignSet];
}

/**
 * 为同一作品旁白排时前后的快照规划绝对刻度命令，可按原旁白 ID 限定同步范围。
 * 同时支持旁白变长延展与变短收拢（可通过 `options.allowShrink: false` 关闭收缩）：
 * - 主画保留空白、转场重叠与最小时长安全边界；主画受钳位时将多余时长保留为镜尾停顿并回退后续旁白防止整片错位；
 * - 叠加轨支持单主画内部跟随、多主画整幕叠加起止边界映射与铺满全片水印裁尾，含显式 beats/stages 的受影响模板记入 beatsNeedRealign；
 * - 音频轨支持点状音效随主画位移（超尾夹回）与铺满全片底乐裁至新片尾（保留淡出与循环相位），其他音频不动；
 * - 任意定稿冲突撤回整批命令；刻度越界或挂靠关系无法排出合法时间轴时抛错，输入快照始终不变。
 */
export function planVisualSyncToNarration(
  workBeforeVoiceRetime: WorkDocument,
  workAfterVoiceRetime: WorkDocument,
  affectedVoiceClipIds?: readonly string[],
  options?: VisualSyncOptions,
): VisualSyncPlan {
  const allowShrink = options?.allowShrink ?? true;
  const before = resolveTimeline(workBeforeVoiceRetime).clips;
  const after = resolveTimeline(workAfterVoiceRetime).clips;
  const mainTracks = workBeforeVoiceRetime.tracks
    .filter(({ kind }) => kind === 'main')
    .map(({ id }) => before.filter(({ trackId }) => trackId === id).sort(byStartTick));
  const voiceTracksAfter = workAfterVoiceRetime.tracks
    .filter(({ kind }) => kind === 'voice')
    .map(({ id }) => after.filter(({ trackId }) => trackId === id).sort(byStartTick));
  const orderedMain = mainTracks.flat().sort(byStartTick);

  const { ownedVoicesByMain, unownedVoices, allVoicesByTrack } = mapVoicesToMainClips(
    workBeforeVoiceRetime,
    workAfterVoiceRetime,
    { before, after, orderedMain },
    affectedVoiceClipIds,
  );
  const mainPlan = planMainRanges({
    workBefore: workBeforeVoiceRetime,
    beforeClips: before,
    mainTracks,
    ownedVoicesByMain,
    unownedVoices,
    allVoicesByTrack,
    allowShrink,
  });
  const { edits: overlayEdits, beatsNeedRealign: overlayBeatsNeedRealign } = planOverlayFollowEdits(
    workBeforeVoiceRetime,
    before,
    orderedMain,
    mainPlan.placements,
  );
  const audioEdits = planAudioFollowEdits(
    workBeforeVoiceRetime,
    before,
    orderedMain,
    mainPlan.placements,
  );
  const beatsNeedRealign = collectBeatsNeedRealign(
    workBeforeVoiceRetime,
    orderedMain,
    mainPlan.placements,
    { overlayBeatsNeedRealign, clampedMainClips: mainPlan.clampedMainClips },
  );

  return applyVisualSyncPlan(workAfterVoiceRetime, {
    mainTracks,
    voiceTracks: voiceTracksAfter,
    placements: mainPlan.placements,
    voiceMoves: mainPlan.voiceMoves,
    ownedVoicesByMain,
    transitionOverlaps: mainPlan.transitionOverlaps,
    overlayEdits,
    audioEdits,
    clampedMainClips: mainPlan.clampedMainClips,
    beatsNeedRealign,
    occlusionRelaxedMainClipIds: mainPlan.occlusionRelaxedMainClipIds,
  });
}
