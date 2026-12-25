import {
  NARRATION_DUCKING,
  narrationDuckWindows,
  type Track,
  type VoiceWindow,
} from '@linetest/contracts';
import {
  AUDIO_MIX_SAMPLE_RATE,
  audioSamples,
  audioSourceSamples,
  audioTimelineSamples,
} from '../../../shared/model/audio-samples.js';

/** 增益区间相对于音频起点。淡变以线性振幅计算，多个特效的振幅倍率相乘。 */
export interface GainWindow extends VoiceWindow {
  gainDb: number;
  fadeInSeconds?: number;
  fadeOutSeconds?: number;
  /** 可选立体声声像（-1..1）或起止线性过渡 `[from, to]`。 */
  pan?: number | readonly [number, number];
}

/** 预览与导出共享的取段参数。闪避区间使用作品绝对时间，源区间使用素材时间。 */
export interface AudioClipTiming {
  startSeconds: number;
  durationSeconds: number;
  sourceStartSeconds: number;
  /** 没有显式源区间或登记长度时，无界循环以解码源尾为准。 */
  sourceDurationSeconds: number;
  loop?: boolean;
  loopOffsetSeconds?: number;
  voice: boolean;
  trackGainDb?: number;
  duckGainDb?: number;
  duckWindows?: VoiceWindow[];
  gains: GainWindow[];
}

/** 混音侧只读轨道标识与控制项，片段沿用已经固化的时间轴。 */
export type AudioTrackControls = Pick<Track, 'id' | 'kind' | 'muted' | 'solo' | 'gainDb'>;

/** 线性增益包络控制点。 */
export interface EnvelopePoint {
  time: number;
  value: number;
  ramp: boolean;
}

/** 计算单段增益特效的淡入与淡出时长；总和超出区间时长时按原比例缩放。 */
export function gainFades(duration: number, fadeIn = 0, fadeOut = 0) {
  // 两段装不下时按原比例分配时长，刚好在同一个峰值相接。
  const sum = fadeIn + fadeOut;
  if (sum <= duration) return [fadeIn, fadeOut] as const;
  const scaledIn = (duration * fadeIn) / sum;
  return [scaledIn, duration - scaledIn] as const;
}

/** 分贝转振幅倍率，用于轨道增益、片段增益及闪避低点。 */
export function gainAmplitude(gainDb: number) {
  return 10 ** (gainDb / 20);
}

/** 从播放头截取包络；在渐变中途起播时，先求出该时刻已经达到的线性振幅。 */
function envelopeFrom(points: readonly EnvelopePoint[], start: number): EnvelopePoint[] {
  let previous: EnvelopePoint | undefined;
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

function gainEnvelope(gain: GainWindow, origin: number, start: number): EnvelopePoint[] {
  const gainStart = origin + gain.startSeconds;
  const gainEnd = origin + gain.endSeconds;
  const peak = gainAmplitude(gain.gainDb);
  const fadeIn = gain.fadeInSeconds ?? 0;
  const fadeOut = gain.fadeOutSeconds ?? 0;
  const points: EnvelopePoint[] = [{ time: gainStart, value: fadeIn > 0 ? 0 : peak, ramp: false }];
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

function duckEnvelope(
  windows: readonly VoiceWindow[],
  gainDb: number,
  start: number,
  end: number,
): EnvelopePoint[] {
  const floor = gainAmplitude(gainDb);
  const points: EnvelopePoint[] = [];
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

function resolvePanRamp(gains: readonly GainWindow[], origin: number, start: number, end: number) {
  const active = gains.find(
    (g) => g.pan !== undefined && origin + g.endSeconds > start && origin + g.startSeconds < end,
  );
  if (!active || active.pan === undefined) return undefined;
  const [rawFrom, rawTo] = typeof active.pan === 'number' ? [active.pan, active.pan] : active.pan;
  const panStart = origin + active.startSeconds;
  const panEnd = origin + active.endSeconds;
  const span = Math.max(1e-6, panEnd - panStart);
  const clampedStart = Math.max(start, panStart);
  const clampedEnd = Math.min(end, panEnd);
  const from = rawFrom + ((rawTo - rawFrom) * (clampedStart - panStart)) / span;
  const to = rawFrom + ((rawTo - rawFrom) * (clampedEnd - panStart)) / span;
  return { start: clampedStart, end: clampedEnd, from, to };
}

/** Web Audio 实时与离线共用的播放计划。循环读指针相对于源区间取模，淡变始终沿作品时钟前进。 */
export function scheduleClip(
  clip: AudioClipTiming,
  playheadSeconds: number,
  bufferDuration = Infinity,
) {
  const source = audioSourceSamples(clip, bufferDuration);
  const timeline = audioTimelineSamples(clip);
  const first = Math.max(audioSamples(playheadSeconds), timeline.start);
  const last = clip.loop ? timeline.end : Math.min(timeline.end, timeline.start + source.length);
  if (source.length <= 0 || first >= last) return;
  const origin = timeline.start / AUDIO_MIX_SAMPLE_RATE;
  const start = Math.max(playheadSeconds, first / AUDIO_MIX_SAMPLE_RATE);
  const samples = last - first;
  const duration = samples / AUDIO_MIX_SAMPLE_RATE;
  const end = last / AUDIO_MIX_SAMPLE_RATE;
  const elapsed = first - timeline.start + timeline.phase;
  // 裁剪相位与播放头经过的样本数相加，在真正可解码的源区间内取模。
  const offset = clip.loop ? elapsed % source.length : elapsed;
  const duckDb = clip.duckGainDb ?? 0;
  const pan = resolvePanRamp(clip.gains, origin, start, end);
  return {
    start,
    offset: (source.start + offset) / AUDIO_MIX_SAMPLE_RATE,
    // Chromium 按向上取整的样本数播放 duration；回乘越过整数时向下移一个浮点精度，避免切点重播。
    duration:
      duration * AUDIO_MIX_SAMPLE_RATE > samples ? duration - duration * Number.EPSILON : duration,
    loop: clip.loop
      ? {
          start: source.start / AUDIO_MIX_SAMPLE_RATE,
          end: (source.start + source.length) / AUDIO_MIX_SAMPLE_RATE,
        }
      : undefined,
    gains: clip.gains
      .filter((gain) => origin + gain.endSeconds > start && origin + gain.startSeconds < end)
      .map((gain) => gainEnvelope(gain, origin, start)),
    duck: duckDb === 0 ? [] : duckEnvelope(clip.duckWindows ?? [], duckDb, start, end),
    ...(pan ? { pan } : {}),
  };
}

/** 用解码源尾收紧各片段的发声结束时间，再重建闪避包络。未探测的素材沿用登记上限。 */
export function resolveAudioMix<T extends { timing: AudioClipTiming; decodedDuration?: number }>(
  entries: readonly T[],
  duckGainDb: number,
) {
  const intervals = entries.map((entry) => {
    const { timing } = entry;
    const { length } = audioSourceSamples(timing, entry.decodedDuration);
    const { start, end } = audioTimelineSamples(timing);
    const endSample = timing.loop && length > 0 ? end : Math.min(end, start + length);
    return { ...entry, endSeconds: endSample / AUDIO_MIX_SAMPLE_RATE };
  });
  const windows =
    duckGainDb === 0
      ? []
      : narrationDuckWindows(
          intervals
            .filter(({ timing }) => timing.voice)
            .map(({ timing, endSeconds }) => ({
              startSeconds: audioSamples(timing.startSeconds) / AUDIO_MIX_SAMPLE_RATE,
              endSeconds,
            })),
        );
  return intervals.map((entry) => {
    const timing = { ...entry.timing };
    delete timing.duckWindows;
    delete timing.duckGainDb;
    const duckWindows = timing.voice
      ? []
      : windows.filter(
          (window) =>
            window.startSeconds < entry.endSeconds &&
            window.endSeconds + NARRATION_DUCKING.releaseSeconds > timing.startSeconds,
        );
    if (duckWindows.length) {
      timing.duckWindows = duckWindows;
      timing.duckGainDb = duckGainDb;
    }
    return { ...entry, timing };
  });
}
