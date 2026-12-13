import { useContext, useEffect, useState } from 'react';
import { TICKS_PER_SECOND, type AssetRecord, type TickRange } from '@linetest/contracts';
import {
  audioSamples,
  audioSourceSamples,
  audioTimelineSamples,
} from '../../shared/model/audio-samples';
import { AssetReaderContext, type AssetContent } from '../../shared/state';

/** 同一素材的片段复用峰值；未配音、失效或读取失败的素材不画模拟波形。 */
export function useClipWaveform(asset: AssetRecord | undefined) {
  const cache = useContext(AssetReaderContext);
  const content = asset && cache?.get(asset);
  const [result, setResult] = useState<{
    content: AssetContent;
    waveform: Awaited<ReturnType<AssetContent['waveform']>>;
  }>();
  useEffect(() => {
    if (!content) {
      setResult(undefined);
      return;
    }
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
  }, [content]);
  return result && result.content === content ? result.waveform : undefined;
}

/** 复用混音的采样边界。循环按解码后有效取段折回，普通片段保留源尾之后的空白。 */
export function waveformWindow(
  waveform: { peaks: readonly number[]; durationSeconds: number },
  range: TickRange,
  sourceRange: TickRange | undefined,
  registeredTicks: number | undefined,
  loopOffsetTicks: number | undefined,
) {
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
  let bars = peaks;
  let viewBox = [
    (2 * peaks.length * source.start) / full,
    0,
    (2 * peaks.length * visible) / full,
    20,
  ];
  if (timing.loop) {
    // 按显示位置反查源峰值，短循环或超长片段也不按循环次数创建节点。
    const count = Math.min(
      2048,
      Math.max(peaks.length, Math.round((peaks.length * length) / full)),
    );
    bars = Array.from({ length: count }, (_, i) => {
      const elapsed = Math.floor(((i + 0.5) * length) / count);
      const sample = source.start + ((timeline.phase + elapsed) % source.length);
      return peaks[Math.floor((sample * peaks.length) / full)] ?? 0;
    });
    viewBox = [0, 0, count * 2, 20];
  }
  return {
    width: timing.loop ? '100%' : (100 * visible) / length + '%',
    viewBox: viewBox.join(' '),
    path: bars.map((v, i) => 'M' + (2 * i + 1) + ' ' + (10 - v * 10) + 'v' + v * 20).join(' '),
  };
}
