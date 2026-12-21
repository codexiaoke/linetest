import {
  MAX_BGM_BEATS,
  MAX_BGM_CLIPS,
  TICKS_PER_SECOND,
  originalAudioId,
  participatesInMix,
  privateAudioSource,
  type AssetRecord,
  type MediaPayload,
  type TickRange,
  type Track,
  type Clip,
  type VideoToolInput,
} from '@linetest/contracts';
import { secToTicks } from '@linetest/core';
import { detectRegisteredBeats } from '../../../domains/media/index.js';
import { bgmPresetBeatTicks, bgmPresetForDigest } from '../../../domains/speech/index.js';
import { isMusicClip } from '../music-clip.js';
import { awaitToolJob, type ToolContext } from '../tool-context.js';

interface MusicClip {
  clipId: string;
  asset: AssetRecord;
  payload: MediaPayload;
  range: TickRange;
}

interface Grid {
  bpm: number;
  beats: readonly number[];
  beatsPerBar?: number;
}

function seconds(ticks: number) {
  return Math.round(ticks / (TICKS_PER_SECOND / 1000)) / 1000;
}

function musicSource(
  track: Track,
  clip: Clip,
  assets: ReadonlyMap<string, AssetRecord>,
  selected: boolean,
) {
  const payload = clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
  if (payload?.kind !== 'media') return;
  const asset = assets.get(payload.assetId);
  if (!asset) return;
  if (asset.kind === 'video' && selected && originalAudioId(payload)) return { asset, payload };
  if (track.kind !== 'audio' || asset.kind !== 'audio') return;
  if (selected || isMusicClip(track, clip.id) || bgmPresetForDigest(asset.sha256))
    return { asset, payload };
}

/** 只读当前采用的候选，静音和独奏按混音规则过滤。普通视频原声须点名才当作底乐。 */
function musicClips(ctx: ToolContext, ranges: ReadonlyMap<string, TickRange>, selected?: string) {
  const { tracks, assets } = ctx.work;
  const solo = tracks.some((track) => track.solo && participatesInMix(track));
  const registered = new Map(assets.map((asset) => [asset.id, asset]));
  const clips: MusicClip[] = [];
  for (const track of tracks) {
    if (track.muted || (solo && !track.solo)) continue;
    for (const clip of track.clips) {
      if (selected && selected !== clip.id) continue;
      const source = musicSource(track, clip, registered, !!selected);
      if (source)
        clips.push({ clipId: clip.id, ...source, range: ranges.get(clip.id) ?? clip.range });
    }
  }
  return clips.sort((a, b) => a.range.startTick - b.range.startTick);
}

async function sourceGrid(ctx: ToolContext, asset: AssetRecord, selected: boolean) {
  const result = ctx.services.analysis?.understanding(asset.id);
  const audio = result?.sha256 === asset.sha256 ? result.audio : undefined;
  if (audio?.hasAudio && audio.beats && audio.bpm) return { beats: audio.beats, bpm: audio.bpm };
  if (audio && !audio.hasAudio) return 'no_beats';
  if (!selected || (asset.kind !== 'video' && privateAudioSource(asset) !== 'generated'))
    return audio ? 'no_beats' : 'analysis_unavailable';
  return detectMusic(ctx, asset);
}

async function detectMusic(ctx: ToolContext, asset: AssetRecord) {
  const { mediaSession, ffmpegPath } = ctx.services;
  if (!mediaSession) return 'analysis_unavailable';
  const host = { directory: ctx.editor.repo.directory, mediaSession };
  try {
    const job = ctx.queue.enqueue({ kind: 'prepare', title: '检测底乐拍点' }, async (signal) => {
      // 原始解码错误可能含本机路径，不进入任务快照。
      try {
        return await detectRegisteredBeats(host, asset, signal, ffmpegPath);
      } catch {
        signal.throwIfAborted();
        throw new Error('底乐拍点检测失败');
      }
    });
    return (await awaitToolJob(ctx, job)) ?? 'no_beats';
  } catch {
    ctx.request.throwIfAborted();
    return 'analysis_unavailable';
  }
}

function playbackWindow(payload: MediaPayload, duration?: number) {
  const play = payload.playback?.mode === 'play' ? payload.playback : undefined;
  const speed = play?.speed ?? 1;
  const origin = payload.implicitPlaybackOrigin;
  const start = origin ? 0 : (payload.sourceRange?.startTick ?? 0);
  const end = Math.min(payload.sourceRange?.endTick ?? Infinity, duration ?? Infinity);
  const period = play?.loop ? Math.round((end - start) / speed) : undefined;
  return { speed, start, end, period, originOffset: origin?.offsetTicks ?? 0 };
}

function loopPhase(payload: MediaPayload, period: number, seek: number) {
  const offset = (payload.loopOffsetTicks ?? 0) + (payload.loopOffsetCarryTicks ?? 0);
  return ((offset % period) + (seek % period)) % period;
}

/** 在查询起点处旋转一轮，按原始拍号标重拍。108/116 BPM 的末小节不足整拍，
 * 下一轮必须由实际源区间重新起拍，不能用舍入后的秒数累加或按裁切后序号数小节。 */
function beatPoints(
  clip: MusicClip,
  grid: Grid,
  window: ReturnType<typeof playbackWindow>,
  fromTick: number,
) {
  const { payload, range } = clip;
  const { speed, start, end, period, originOffset } = window;
  const seek = Math.max(0, fromTick - range.startTick);
  const phase = period ? loopPhase(payload, period, seek) : 0;
  const points = [];
  for (const [index, tick] of grid.beats.entries()) {
    if (tick < start || tick >= end) continue;
    const local = Math.round((tick - start) / speed) - originOffset;
    const delta = period ? (local - phase + period) % period : local - seek;
    const at = range.startTick + seek + delta;
    if (delta < 0 || at >= range.endTick) continue;
    points.push({ at, downbeat: grid.beatsPerBar && index % grid.beatsPerBar === 0 });
  }
  return points.sort((a, b) => a.at - b.at);
}

function projectGrid(clip: MusicClip, grid: Grid, fromTick: number, duration?: number) {
  const window = playbackWindow(clip.payload, duration);
  const { period, speed } = window;
  if (period !== undefined && (!Number.isSafeInteger(period) || seconds(period) <= 0))
    return { status: 'unknown_duration' };
  const points = beatPoints(clip, grid, window, fromTick);
  const page = points.slice(0, MAX_BGM_BEATS);
  return {
    status: 'ready',
    bpm: grid.bpm * speed,
    beatsSec: page.map(({ at }) => seconds(at)),
    ...(grid.beatsPerBar && {
      beatsPerBar: grid.beatsPerBar,
      downbeatsSec: page.filter((p) => p.downbeat).map(({ at }) => seconds(at)),
    }),
    ...(period && { repeatEverySec: seconds(period) }),
    ...(points.length > page.length && { truncated: true }),
    ...(speed !== 1 && { timingOnly: true }),
  };
}

async function describeMusic(
  ctx: ToolContext,
  clip: MusicClip,
  fromTick: number,
  selected: boolean,
) {
  const { clipId, asset, payload, range } = clip;
  const preset = bgmPresetForDigest(asset.sha256);
  const base = {
    clipId,
    assetId: asset.id,
    startSec: seconds(range.startTick),
    endSec: seconds(range.endTick),
    presetId: preset?.id,
  };
  if (payload.playback?.mode === 'freeze' || payload.playback?.reverse)
    return { ...base, status: 'unsupported_playback' };
  const grid = preset
    ? (bgmPresetBeatTicks(preset.id, preset.durationTicks) ?? 'no_beats')
    : await sourceGrid(ctx, asset, selected);
  if (typeof grid === 'string') return { ...base, status: grid };
  const duration =
    preset?.durationTicks ??
    asset.durationTicks ??
    ctx.services.analysis?.understanding(asset.id)?.durationTicks;
  return { ...base, ...projectGrid(clip, grid, fromTick, duration) };
}

/** 默认大纲只读已有结果。按片段点查可越过片段上限，并显式请求检测视频音乐。 */
export async function outlineMusic(
  ctx: ToolContext,
  ranges: ReadonlyMap<string, TickRange>,
  input: VideoToolInput<'inspect_work'>,
) {
  const from = secToTicks(input.beatFromSec ?? 0);
  const clips = musicClips(ctx, ranges, input.bgmClipId).filter((c) => c.range.endTick > from);
  if (!clips.length) return {};
  return {
    bgmBeats: await Promise.all(
      clips
        .slice(0, MAX_BGM_CLIPS)
        .map((clip) => describeMusic(ctx, clip, from, !!input.bgmClipId)),
    ),
    ...(clips.length > MAX_BGM_CLIPS && { bgmBeatsTruncated: true }),
  };
}
