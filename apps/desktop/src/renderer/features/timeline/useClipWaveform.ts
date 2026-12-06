import { useContext, useEffect, useState } from 'react';
import type { AssetRecord } from '@linetest/contracts';
import { AssetReaderContext, type AssetContent } from '../../shared/state';

/** 同一素材的片段复用峰值；未配音、失效或读取失败的素材不画模拟波形。 */
export function useClipWaveform(asset: AssetRecord | undefined) {
  const cache = useContext(AssetReaderContext);
  const content = asset && cache?.get(asset);
  const [result, setResult] = useState<{ content: AssetContent; peaks: readonly number[] }>();
  useEffect(() => {
    if (!content) {
      setResult(undefined);
      return;
    }
    let active = true;
    void content.waveform().then(
      (peaks) => {
        if (active) setResult({ content, peaks });
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [content]);
  return result && result.content === content ? result.peaks : undefined;
}
