import {
  TICKS_PER_SECOND,
  effectiveDuckGainDb,
  originalAudioId,
  type AssetRecord,
  type WorkAudioMixConfig,
} from '@linetest/contracts';
import type { PreparedWorkScenes } from '@linetest/scene-runtime';
import {
  gainFades,
  resolveAudioMix,
  type AudioClipTiming,
  type AudioTrackControls,
  type GainWindow,
} from './audio-envelope.js';

type PreparedClip = PreparedWorkScenes['clips'][number];

interface AudibleAudioEntry {
  clip: PreparedClip;
  asset: AssetRecord;
  track: AudioTrackControls;
  loop: boolean;
  startTick: number;
  endTick: number;
  sourceStart: number;
  sourceEnd: number;
  lead: number;
  tail: number;
}

function resolveAudibleTracks(
  scene: PreparedWorkScenes,
  tracks: readonly AudioTrackControls[],
): Map<string, AudioTrackControls> {
  // 以已准备的采用候选为准，试听 A/B 或待审版本时也按当前画面决定哪些轨道参与独奏。
  const withVoice = new Set(
    scene.clips.filter((c) => originalAudioId(c.payload)).map((c) => c.trackId),
  );
  const soundTracks = tracks.filter(
    (track) => track.kind === 'voice' || track.kind === 'audio' || withVoice.has(track.id),
  );
  const hasSolo = soundTracks.some((track) => track.solo === true);
  return new Map(
    soundTracks
      .filter((track) => !track.muted && (!hasSolo || track.solo))
      .map((track) => [track.id, track]),
  );
}

type AudioClipPayload = Extract<PreparedClip['payload'], { kind: 'media' | 'narration' }>;

interface ResolvedAudioSource {
  payload: AudioClipPayload;
  asset: AssetRecord;
  original: string | undefined;
  loop: boolean;
}

function resolvePlaybackLoop(payload: AudioClipPayload, clipTitle: string): boolean {
  if (payload.kind !== 'media' || !payload.playback) return false;
  const { playback } = payload;
  if (playback.mode !== 'play' || playback.speed !== 1 || playback.reverse) {
    throw Error('当前音轨仅支持正向原速取段：' + clipTitle);
  }
  return Boolean(playback.loop);
}

function resolveAudioSource(
  clip: PreparedClip,
  track: AudioTrackControls,
  registered: ReadonlyMap<string, AssetRecord>,
): ResolvedAudioSource | undefined {
  const payload = clip.payload;
  if (payload.kind !== 'media' && payload.kind !== 'narration') return undefined;
  if (!payload.assetId) return undefined;
  const original = originalAudioId(payload);
  const isAudioTrack = track.kind === 'audio' || track.kind === 'voice';
  if (!original && !isAudioTrack) return undefined;
  const assetId = original ?? payload.assetId;
  const asset = registered.get(assetId);
  if (!asset) throw Error('音频素材未登记：' + assetId);
  if (asset.kind !== 'audio') return undefined;
  return { payload, asset, original, loop: resolvePlaybackLoop(payload, clip.title) };
}

function resolveVideoDurationLimit(
  payload: AudioClipPayload,
  scene: PreparedWorkScenes,
  registered: ReadonlyMap<string, AssetRecord>,
): number {
  const assetId = payload.assetId ?? '';
  const fromScene = scene.mediaSources[assetId]?.durationTicks;
  if (fromScene !== undefined) return fromScene;
  return registered.get(assetId)?.durationTicks ?? Infinity;
}

function resolveSourceBounds(
  clip: PreparedClip,
  resolved: ResolvedAudioSource,
  scene: PreparedWorkScenes,
  registered: ReadonlyMap<string, AssetRecord>,
): { sourceStart: number; sourceEnd: number } | undefined {
  const { payload, asset, original, loop } = resolved;
  // 与 evaluateMedia 一致，隐式窗口从原片零点累计裁切偏移，不能再叠加 sourceRange。
  const origin = original && payload.kind === 'media' ? payload.implicitPlaybackOrigin : undefined;
  const source = origin ? undefined : payload.sourceRange;
  const sourceStart = origin ? origin.offsetTicks : (source?.startTick ?? 0);
  const { startTick, endTick } = clip.timing.range;
  const defaultEnd = loop ? Infinity : sourceStart + endTick - startTick;
  const originalCap = original
    ? Math.min(resolveVideoDurationLimit(payload, scene, registered), defaultEnd)
    : Infinity;
  const sourceEnd = Math.min(
    source?.endTick ?? defaultEnd,
    asset.durationTicks ?? Infinity,
    originalCap,
  );
  if (sourceEnd <= sourceStart) return undefined;
  return { sourceStart, sourceEnd };
}

function resolveAudibleClipEntry(
  clip: PreparedClip,
  scene: PreparedWorkScenes,
  registered: ReadonlyMap<string, AssetRecord>,
  audible: ReadonlyMap<string, AudioTrackControls>,
): AudibleAudioEntry | undefined {
  const track = audible.get(clip.trackId);
  if (!track) return undefined;
  const resolved = resolveAudioSource(clip, track, registered);
  if (!resolved) return undefined;
  const bounds = resolveSourceBounds(clip, resolved, scene, registered);
  if (!bounds) return undefined;
  const { startTick, endTick } = clip.timing.range;
  return {
    clip,
    asset: resolved.asset,
    track,
    loop: resolved.loop,
    startTick,
    endTick,
    sourceStart: bounds.sourceStart,
    sourceEnd: bounds.sourceEnd,
    lead: 0,
    tail: 0,
  };
}

function applyAudioTransitions(entries: readonly AudibleAudioEntry[], scene: PreparedWorkScenes) {
  const byId = new Map(entries.map((entry) => [entry.clip.id, entry]));
  const workEnd = scene.clips.reduce((end, c) => Math.max(end, c.timing.range.endTick), 0);
  for (const transition of scene.transitions) {
    const offset = transition.audioOffsetTicks;
    if (!offset) continue;
    const from = byId.get(transition.fromClipId);
    const to = byId.get(transition.toClipId);
    if (!from || !to || from.track.id !== to.track.id || from.endTick !== to.startTick) continue;
    // 循环片段始终使用选定的源区间与时间轴边界，交错只改变相邻的非循环片段。
    if (offset < 0 && !to.loop) {
      // J-cut：后镜源入点与播放起点同步提前，受源头与时间轴零点限制。
      to.lead = Math.max(to.lead, Math.min(-offset, to.startTick, to.sourceStart));
    } else if (offset > 0 && !from.loop) {
      // L-cut 只续播切点处仍在发声的原声，短取段留下的静音尾部不能被补回。
      if (from.sourceEnd - from.sourceStart < from.endTick - from.startTick) continue;
      // 继续读取前镜原声，最多延至源尾或成片末尾。
      const sourceLimit = from.asset.durationTicks ?? from.sourceEnd;
      const remaining = sourceLimit - from.sourceStart - (from.endTick - from.startTick);
      from.tail = Math.max(from.tail, Math.min(offset, remaining, workEnd - from.endTick));
    }
  }
}

function buildClipGains(
  clip: PreparedClip,
  startTick: number,
  endTick: number,
  audioStart: number,
) {
  const gains: GainWindow[] = [];
  for (const { effect, startTick: effectStart, endTick: effectEnd } of clip.effects) {
    const start = Math.max(startTick, effectStart);
    const end = Math.min(endTick, effectEnd);
    if (effect.kind !== 'gain' || start >= end) continue;
    const [fadeIn, fadeOut] = gainFades(end - start, effect.fadeInTicks, effect.fadeOutTicks);
    gains.push({
      startSeconds: (start - audioStart) / TICKS_PER_SECOND,
      endSeconds: (end - audioStart) / TICKS_PER_SECOND,
      gainDb: effect.gainDb,
      ...(fadeIn > 0 ? { fadeInSeconds: fadeIn / TICKS_PER_SECOND } : {}),
      ...(fadeOut > 0 ? { fadeOutSeconds: fadeOut / TICKS_PER_SECOND } : {}),
      ...(effect.pan !== undefined ? { pan: effect.pan } : {}),
    });
  }
  return gains;
}

function buildIntervalEntry(entry: AudibleAudioEntry) {
  const { clip, asset, track, loop, startTick, endTick, sourceStart, sourceEnd, lead, tail } =
    entry;
  const { payload } = clip;
  const audioStart = startTick - lead;
  const duration = endTick - startTick + lead + tail;
  const sourceOut =
    tail > 0 ? Math.max(sourceEnd, sourceStart + endTick - startTick + tail) : sourceEnd;
  const sourceDuration = sourceOut - sourceStart + lead;
  const loopOffsetSeconds =
    loop && payload.kind === 'media' && payload.loopOffsetTicks !== undefined
      ? (payload.loopOffsetTicks + (payload.loopOffsetCarryTicks ?? 0)) / TICKS_PER_SECOND
      : undefined;
  const timing: AudioClipTiming = {
    startSeconds: audioStart / TICKS_PER_SECOND,
    durationSeconds: duration / TICKS_PER_SECOND,
    sourceStartSeconds: (sourceStart - lead) / TICKS_PER_SECOND,
    sourceDurationSeconds: sourceDuration / TICKS_PER_SECOND,
    ...(loop ? { loop } : {}),
    ...(loopOffsetSeconds !== undefined ? { loopOffsetSeconds } : {}),
    voice: track.kind === 'voice' || Boolean(originalAudioId(payload)),
    ...(track.gainDb === undefined ? {} : { trackGainDb: track.gainDb }),
    gains: buildClipGains(clip, startTick, endTick, audioStart),
  };
  return { timing, asset };
}

/** 从已解析的挂靠和特效生成统一混音计划，过滤静音与非独奏后再计算旁白闪避。 */
export function audioIntervals(
  scene: PreparedWorkScenes,
  assets: readonly AssetRecord[],
  tracks: readonly AudioTrackControls[],
  audioMix?: WorkAudioMixConfig,
) {
  const registered = new Map(assets.map((a) => [a.id, a]));
  const audible = resolveAudibleTracks(scene, tracks);
  const clips: AudibleAudioEntry[] = [];
  for (const clip of scene.clips) {
    const entry = resolveAudibleClipEntry(clip, scene, registered, audible);
    if (entry) clips.push(entry);
  }
  applyAudioTransitions(clips, scene);
  return resolveAudioMix(clips.map(buildIntervalEntry), effectiveDuckGainDb(audioMix));
}
