import {
  TICKS_PER_SECOND,
  effectiveDuckGainDb,
  narrationDuckWindows,
  NARRATION_DUCKING,
  type AssetRecord,
  type Track,
  type VoiceWindow,
  type WorkAudioMixConfig,
} from '@linetest/contracts';
import type { PreparedWorkScenes } from '@linetest/scene-runtime';

/** 增益区间相对于音频起点。淡变以线性振幅计算，多个特效的振幅倍率相乘。 */
interface GainWindow extends VoiceWindow {
  gainDb: number;
  fadeInSeconds?: number;
  fadeOutSeconds?: number;
}

/** 预览与导出共享的取段参数。闪避区间使用作品绝对时间，源区间使用素材时间。 */
export interface AudioClipTiming {
  startSeconds: number;
  durationSeconds: number;
  sourceStartSeconds: number;
  sourceDurationSeconds: number;
  loop?: boolean;
  trackGainDb?: number;
  duckGainDb?: number;
  duckWindows?: VoiceWindow[];
  gains: GainWindow[];
}

/** 混音侧只读轨道标识与控制项，片段沿用已经固化的时间轴。 */
export type AudioTrackControls = Pick<Track, 'id' | 'kind' | 'muted' | 'solo' | 'gainDb'>;

function gainFades(duration: number, fadeIn = 0, fadeOut = 0) {
  // 两段装不下时按原比例分配时长，刚好在同一个峰值相接。
  const sum = fadeIn + fadeOut;
  if (sum <= duration) return [fadeIn, fadeOut] as const;
  const scaledIn = (duration * fadeIn) / sum;
  return [scaledIn, duration - scaledIn] as const;
}

/** 从已解析的挂靠和特效生成统一混音计划，过滤静音与非独奏后再计算旁白闪避。 */
export function audioIntervals(
  scene: PreparedWorkScenes,
  assets: readonly AssetRecord[],
  tracks: readonly AudioTrackControls[],
  audioMix?: WorkAudioMixConfig,
) {
  const registered = new Map(assets.map((a) => [a.id, a]));
  const soundTracks = tracks.filter((track) => track.kind === 'voice' || track.kind === 'audio');
  const hasSolo = soundTracks.some((track) => track.solo === true);
  const audible = new Map(
    soundTracks
      .filter((track) => !track.muted && (!hasSolo || track.solo))
      .map((track) => [track.id, track]),
  );
  const clips = scene.clips.flatMap((clip) => {
    const track = audible.get(clip.trackId);
    if (!track) return [];
    const payload = clip.payload;
    if ((payload.kind !== 'media' && payload.kind !== 'narration') || !payload.assetId) return [];
    const asset = registered.get(payload.assetId);
    if (!asset) throw Error('音频素材未登记：' + payload.assetId);
    if (asset.kind !== 'audio') return [];
    const playback = payload.kind === 'media' && payload.playback;
    if (playback && (playback.mode !== 'play' || playback.speed !== 1 || playback.reverse))
      throw Error('当前音轨仅支持正向原速取段：' + clip.title);
    const loop = (playback && playback.loop) || false;
    const source = payload.kind === 'media' ? payload.sourceRange : undefined;
    const sourceStart = source?.startTick ?? 0;
    const { startTick, endTick } = clip.timing.range;
    const defaultEnd =
      (loop ? asset.durationTicks : undefined) ?? sourceStart + endTick - startTick;
    const sourceEnd = Math.min(source?.endTick ?? defaultEnd, asset.durationTicks ?? Infinity);
    if (sourceEnd <= sourceStart) return [];
    return [
      { clip, asset, track, loop, startTick, endTick, sourceStart, sourceEnd, lead: 0, tail: 0 },
    ];
  });

  const byId = new Map(clips.map((entry) => [entry.clip.id, entry]));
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
      // L-cut：继续读取前镜原声，最多延至源尾或成片末尾。
      const sourceLimit = from.asset.durationTicks ?? from.sourceEnd;
      const remaining = sourceLimit - from.sourceStart - (from.endTick - from.startTick);
      from.tail = Math.max(from.tail, Math.min(offset, remaining, workEnd - from.endTick));
    }
  }

  const intervals = clips.map((entry) => {
    const { clip, asset, track, loop, startTick, endTick, sourceStart, sourceEnd, lead, tail } =
      entry;
    const audioStart = startTick - lead;
    const duration = endTick - startTick + lead + tail;
    const sourceOut =
      tail > 0 ? Math.max(sourceEnd, sourceStart + endTick - startTick + tail) : sourceEnd;
    const sourceDuration = sourceOut - sourceStart + lead;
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
      });
    }
    const timing: AudioClipTiming = {
      startSeconds: audioStart / TICKS_PER_SECOND,
      durationSeconds: duration / TICKS_PER_SECOND,
      sourceStartSeconds: (sourceStart - lead) / TICKS_PER_SECOND,
      sourceDurationSeconds: sourceDuration / TICKS_PER_SECOND,
      ...(loop ? { loop } : {}),
      ...(track.gainDb === undefined ? {} : { trackGainDb: track.gainDb }),
      gains,
    };
    return {
      timing,
      asset,
      voice: track.kind === 'voice',
      endSeconds:
        (audioStart + (loop ? duration : Math.min(duration, sourceDuration))) / TICKS_PER_SECOND,
    };
  });
  const duckGainDb = effectiveDuckGainDb(audioMix);
  const windows =
    duckGainDb === 0
      ? []
      : narrationDuckWindows(
          intervals
            .filter((interval) => interval.voice)
            .map(({ timing, endSeconds }) => ({
              startSeconds: timing.startSeconds,
              endSeconds,
            })),
        );
  return intervals.map(({ timing, asset, voice, endSeconds }) => {
    const duckWindows = voice
      ? []
      : windows.filter(
          (window) =>
            window.startSeconds < endSeconds &&
            window.endSeconds + NARRATION_DUCKING.releaseSeconds > timing.startSeconds,
        );
    if (duckWindows.length) {
      timing.duckWindows = duckWindows;
      timing.duckGainDb = duckGainDb;
    }
    return { timing, asset, endSeconds };
  });
}

interface Point {
  time: number;
  value: number;
  ramp: boolean;
}

/** 分贝转振幅倍率，用于轨道增益、片段增益及闪避低点。 */
export function gainAmplitude(gainDb: number) {
  return 10 ** (gainDb / 20);
}

/** 从播放头截取包络；在渐变中途起播时，先求出该时刻已经达到的线性振幅。 */
function envelopeFrom(points: readonly Point[], start: number): Point[] {
  let previous: Point | undefined;
  for (const point of points) {
    if (point.time > start) {
      const initial =
        previous && point.ramp
          ? previous.value +
            ((point.value - previous.value) * (start - previous.time)) /
              (point.time - previous.time)
          : (previous?.value ?? 1);
      return [
        { time: start, value: initial, ramp: false },
        ...points.filter((p) => p.time > start),
      ];
    }
    previous = point;
  }
  return [{ time: start, value: previous?.value ?? 1, ramp: false }];
}

function gainEnvelope(gain: GainWindow, origin: number, start: number) {
  const gainStart = origin + gain.startSeconds;
  const gainEnd = origin + gain.endSeconds;
  const peak = gainAmplitude(gain.gainDb);
  const fadeIn = gain.fadeInSeconds ?? 0;
  const fadeOut = gain.fadeOutSeconds ?? 0;
  const points: Point[] = [{ time: gainStart, value: fadeIn > 0 ? 0 : peak, ramp: false }];
  if (fadeIn > 0) points.push({ time: gainStart + fadeIn, value: peak, ramp: true });
  if (fadeOut > 0) {
    // 淡入和淡出相接时浮点换算可能相差一个舍入单位，只保留一个峰值时刻。
    const fadeOutStart = gainEnd - fadeOut;
    if (fadeOutStart > gainStart + fadeIn)
      points.push({ time: fadeOutStart, value: peak, ramp: false });
    points.push({ time: gainEnd, value: 0, ramp: true });
  }
  points.push({ time: gainEnd, value: 1, ramp: false });
  return envelopeFrom(points, start);
}

function duckEnvelope(windows: readonly VoiceWindow[], gainDb: number, start: number, end: number) {
  const floor = gainAmplitude(gainDb);
  const points: Point[] = [];
  for (const window of windows) {
    const { startSeconds, endSeconds } = window;
    const attackEnd = Math.min(endSeconds, startSeconds + NARRATION_DUCKING.attackSeconds);
    const releaseEnd = endSeconds + NARRATION_DUCKING.releaseSeconds;
    if (releaseEnd <= start || startSeconds >= end) continue;
    points.push(
      { time: startSeconds, value: 1, ramp: false },
      { time: attackEnd, value: floor, ramp: true },
      { time: endSeconds, value: floor, ramp: false },
      { time: releaseEnd, value: 1, ramp: true },
    );
  }
  return points.length ? envelopeFrom(points, start) : [];
}

/** Web Audio 实时与离线共用的播放计划。循环读指针相对于源区间取模，淡变始终沿作品时钟前进。 */
export function scheduleClip(
  clip: AudioClipTiming,
  playheadSeconds: number,
  bufferDuration = Infinity,
) {
  const start = Math.max(playheadSeconds, clip.startSeconds);
  const sourceDuration = Math.min(
    bufferDuration - clip.sourceStartSeconds,
    clip.sourceDurationSeconds,
  );
  const end =
    clip.startSeconds +
    (clip.loop ? clip.durationSeconds : Math.min(clip.durationSeconds, sourceDuration));
  if (sourceDuration <= 0 || start >= end) return;
  const elapsed = start - clip.startSeconds;
  let offset = elapsed;
  if (clip.loop) {
    offset = elapsed % sourceDuration;
    // 秒数换算的舍入误差不能把整圈起播误判成上一圈末尾。
    if (sourceDuration - offset <= Number.EPSILON * Math.max(start, sourceDuration) * 4) offset = 0;
  }
  const duckDb = clip.duckGainDb ?? 0;
  return {
    start,
    offset: clip.sourceStartSeconds + offset,
    duration: end - start,
    loop: clip.loop
      ? { start: clip.sourceStartSeconds, end: clip.sourceStartSeconds + sourceDuration }
      : undefined,
    gains: clip.gains
      .filter(
        (gain) =>
          clip.startSeconds + gain.endSeconds > start &&
          clip.startSeconds + gain.startSeconds < end,
      )
      .map((gain) => gainEnvelope(gain, clip.startSeconds, start)),
    duck: duckDb === 0 ? [] : duckEnvelope(clip.duckWindows ?? [], duckDb, start, end),
  };
}
