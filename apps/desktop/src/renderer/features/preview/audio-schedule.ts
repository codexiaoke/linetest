import {
  TICKS_PER_SECOND,
  narrationDuckWindows,
  NARRATION_DUCKING,
  type VoiceWindow,
  type AssetRecord,
} from '@linetest/contracts';
import type { PreparedWorkScenes } from '@linetest/scene-runtime';

interface GainWindow extends VoiceWindow {
  gainDb: number;
}

/** 绝对时间来自宿主已解析的挂靠、取段与特效，源起点另计。 */
export function audioIntervals(scene: PreparedWorkScenes, assets: readonly AssetRecord[]) {
  const registered = new Map(assets.map((a) => [a.id, a]));
  const clips = scene.clips.flatMap((clip) => {
    if (clip.trackKind !== 'voice' && clip.trackKind !== 'audio') return [];
    const payload = clip.payload;
    if ((payload.kind !== 'media' && payload.kind !== 'narration') || !payload.assetId) return [];
    const asset = registered.get(payload.assetId);
    if (!asset) throw Error('音频素材未登记：' + payload.assetId);
    // 旁白/音频轨上若误放了视频或图片（例如无声录屏），跳过音频解码以免触发 Unable to decode audio data。
    if (asset.kind !== 'audio') return [];
    const playback = payload.kind === 'media' && payload.playback;
    if (
      playback &&
      (playback.mode !== 'play' || playback.speed !== 1 || playback.reverse || playback.loop)
    )
      throw Error('当前音轨仅支持正向原速取段：' + clip.title);
    const source = payload.kind === 'media' ? payload.sourceRange : undefined;
    const sourceStart = source?.startTick ?? 0;
    const { startTick, endTick } = clip.timing.range;
    const length = Math.min(
      endTick - startTick,
      Math.min(source?.endTick ?? Infinity, asset.durationTicks ?? Infinity) - sourceStart,
    );
    if (length <= 0) return [];
    const gains: GainWindow[] = clip.effects.flatMap(({ effect, startTick, endTick }) =>
      effect.kind === 'gain'
        ? [
            {
              startSeconds: startTick / TICKS_PER_SECOND,
              endSeconds: endTick / TICKS_PER_SECOND,
              gainDb: effect.gainDb,
            },
          ]
        : [],
    );
    return [
      {
        asset,
        voice: clip.trackKind === 'voice',
        startSeconds: startTick / TICKS_PER_SECOND,
        endSeconds: (startTick + length) / TICKS_PER_SECOND,
        sourceStart: sourceStart / TICKS_PER_SECOND,
        gains,
      },
    ];
  });
  const windows = narrationDuckWindows(clips.filter((c) => c.voice));
  return clips.map((clip) => ({ ...clip, duck: clip.voice ? [] : windows }));
}

type Interval = ReturnType<typeof audioIntervals>[number];
interface Point {
  time: number;
  value: number;
  ramp: boolean;
}

function duckEnvelope(windows: readonly VoiceWindow[], start: number, end: number) {
  const floor = 10 ** (NARRATION_DUCKING.gainDb / 20);
  let initial = 1;
  const points: Point[] = [];
  for (const w of windows) {
    const attackEnd = Math.min(w.endSeconds, w.startSeconds + NARRATION_DUCKING.attackSeconds);
    const releaseEnd = w.endSeconds + NARRATION_DUCKING.releaseSeconds;
    if (releaseEnd <= start || w.startSeconds >= end) continue;
    if (start >= w.endSeconds)
      initial = floor + ((1 - floor) * (start - w.endSeconds)) / NARRATION_DUCKING.releaseSeconds;
    else if (start >= w.startSeconds)
      initial =
        1 - (1 - floor) * Math.min(1, (start - w.startSeconds) / (attackEnd - w.startSeconds));
    for (const p of [
      { time: w.startSeconds, value: 1, ramp: false },
      { time: attackEnd, value: floor, ramp: true },
      { time: w.endSeconds, value: floor, ramp: false },
      { time: releaseEnd, value: 1, ramp: true },
    ])
      if (p.time > start) points.push(p);
  }
  return [{ time: start, value: initial, ramp: false }, ...points];
}

/** 从播放头（含解码耗时）裁去已播放区间。片段增益与闪避分别作用在串联的两个增益节点。 */
export function scheduleClip(clip: Interval, playheadSeconds: number) {
  const start = Math.max(playheadSeconds, clip.startSeconds);
  if (start >= clip.endSeconds) return;
  const edges = new Set([start]);
  for (const gain of clip.gains)
    for (const t of [gain.startSeconds, gain.endSeconds])
      if (t > start && t < clip.endSeconds) edges.add(t);
  const gains = [...edges]
    .sort((a, b) => a - b)
    .map((time) => {
      const db = clip.gains.reduce(
        (sum, g) => sum + (time >= g.startSeconds && time < g.endSeconds ? g.gainDb : 0),
        0,
      );
      return { time, value: 10 ** (db / 20), ramp: false };
    });
  return {
    start,
    offset: clip.sourceStart + start - clip.startSeconds,
    duration: clip.endSeconds - start,
    gains,
    duck: duckEnvelope(clip.duck, start, clip.endSeconds),
  };
}
