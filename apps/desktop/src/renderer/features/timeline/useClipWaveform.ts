import { useContext, useEffect, useState } from 'react';
import { TICKS_PER_SECOND, type AssetRecord, type TickRange } from '@linetest/contracts';
import {
  audioSamples,
  audioSourceSamples,
  audioTimelineSamples,
} from '../../shared/model/audio-samples';
import { AssetReaderContext, type AssetContent } from '../../shared/state';

export interface WaveformWindowInput {
  waveform: { peaks: readonly number[]; durationSeconds: number };
  range: TickRange;
  sourceRange?: TickRange | undefined;
  registeredTicks?: number | undefined;
  loopOffsetTicks?: number | undefined;
}

/** 同一素材的片段复用峰值；未配音、失效或读取失败的素材不画模拟波形。 */
export function useClipWaveform(asset: AssetRecord | undefined) {
  const cache = useContext(AssetReaderContext);
  const content = asset && cache?.get(asset);
  const [result, setResult] = useState<{
    content: AssetContent;
    waveform: Awaited<ReturnType<AssetContent['waveform']>>;
  }>();
  // Activity 重新显示会重新连接副作用。对空波形反复写入相同状态会让未重绘的片段积压更新。
  // 仅在已载入的素材发生变化时丢弃旧结果，同一素材恢复显示也不必再订阅已完成的请求。
  if (result && result.content !== content) setResult(undefined);
  useEffect(() => {
    if (!content || result) return;
    let active = true;
    void content.waveform().then(
      (waveform) => {
        if (active) setResult({ content, waveform });
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [content, result]);
  return result && result.content === content ? result.waveform : undefined;
}

/** 按显示位置反查循环片段的源峰值，短循环或超长片段也不按循环次数创建节点。 */
function buildLoopWaveformBars(input: {
  peaks: readonly number[];
  full: number;
  length: number;
  sourceStart: number;
  sourceLength: number;
  phase: number;
}) {
  const { peaks, full, length, sourceStart, sourceLength, phase } = input;
  const count = Math.min(2048, Math.max(peaks.length, Math.round((peaks.length * length) / full)));
  const bars = Array.from({ length: count }, (_, i) => {
    const elapsed = Math.floor(((i + 0.5) * length) / count);
    const sample = sourceStart + ((phase + elapsed) % sourceLength);
    return peaks[Math.floor((sample * peaks.length) / full)] ?? 0;
  });
  return { bars, viewBox: [0, 0, count * 2, 20] };
}

/** 复用混音的采样边界。循环按解码后有效取段折回，普通片段保留源尾之后的空白。 */
export function waveformWindow({
  waveform,
  range,
  sourceRange,
  registeredTicks,
  loopOffsetTicks,
}: WaveformWindowInput) {
  const { peaks, durationSeconds } = waveform;
  const full = audioSamples(durationSeconds);
  const start = sourceRange?.startTick ?? 0;
  const end = Math.min(sourceRange?.endTick ?? Infinity, registeredTicks ?? Infinity);
  const timing = {
    startSeconds: range.startTick / TICKS_PER_SECOND,
    durationSeconds: (range.endTick - range.startTick) / TICKS_PER_SECOND,
    sourceStartSeconds: start / TICKS_PER_SECOND,
    sourceDurationSeconds: (end - start) / TICKS_PER_SECOND,
    loop: loopOffsetTicks !== undefined,
    loopOffsetSeconds: (loopOffsetTicks ?? 0) / TICKS_PER_SECOND,
  };
  const source = audioSourceSamples(timing, durationSeconds);
  const timeline = audioTimelineSamples(timing);
  const length = timeline.end - timeline.start;
  if (!peaks.length || length <= 0 || source.length <= 0) return;
  const visible = Math.min(length, source.length);
  const sampled = timing.loop
    ? buildLoopWaveformBars({
        peaks,
        full,
        length,
        sourceStart: source.start,
        sourceLength: source.length,
        phase: timeline.phase,
      })
    : {
        bars: peaks,
        viewBox: [
          (2 * peaks.length * source.start) / full,
          0,
          (2 * peaks.length * visible) / full,
          20,
        ],
      };
  return {
    width: timing.loop ? '100%' : (100 * visible) / length + '%',
    viewBox: sampled.viewBox.join(' '),
    path: sampled.bars
      .map((v, i) => 'M' + (2 * i + 1) + ' ' + (10 - v * 10) + 'v' + v * 20)
      .join(' '),
  };
}
