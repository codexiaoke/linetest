import { useContext, useEffect, useState } from 'react';
import type { AssetAnalysisStatus, AssetUnderstandingDetail } from '@linetest/contracts';
import { AssetUnderstandingContext } from '../../shared/state';

/** 调用方按登记素材与指纹挂载；无关快照和搜索词变化均复用本次读取。 */
export function useAssetUnderstanding(
  assetId: string,
  analysis: AssetAnalysisStatus,
  includeKeyframes: boolean,
) {
  const read = useContext(AssetUnderstandingContext);
  const [result, setResult] = useState<{ detail: AssetUnderstandingDetail } | { error: string }>();
  const { status, transcriptStatus, segmentCount, shotCount } = analysis;
  useEffect(() => {
    if (!read || status !== 'done') return;
    let active = true;
    void read(assetId, includeKeyframes).then(
      (detail) => {
        if (active) setResult({ detail });
      },
      (error: unknown) => {
        if (active)
          setResult({ error: error instanceof Error ? error.message : '素材理解缓存不可用' });
      },
    );
    return () => {
      active = false;
    };
  }, [read, assetId, includeKeyframes, status, transcriptStatus, segmentCount, shotCount]);
  return read ? result : { error: '当前宿主未接通素材详情' };
}
