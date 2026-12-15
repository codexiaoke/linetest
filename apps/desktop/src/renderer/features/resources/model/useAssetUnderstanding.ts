import { useContext, useEffect, useState } from 'react';
import type { AssetAnalysisStatus, AssetUnderstandingDetail } from '@linetest/contracts';
import { userError } from '../../../shared/model';
import { AssetUnderstandingContext } from '../../../shared/state';

/** 调用方按登记素材与指纹挂载；无关快照和搜索词变化均复用本次读取。 */
export function useAssetUnderstanding(
  assetId: string,
  analysis: AssetAnalysisStatus,
  includeKeyframes: boolean,
) {
  const read = useContext(AssetUnderstandingContext);
  const [result, setResult] = useState<{ detail: AssetUnderstandingDetail } | { error: string }>();
  const { status, transcriptStatus, segmentCount, shotCount } = analysis;
  // 质量或构图重试可能在两次快照之间完成，此时只有错误消失，镜头数和转写状态都不变。
  useEffect(() => {
    if (!read || status !== 'done') return;
    let active = true;
    void read(assetId, includeKeyframes).then(
      (detail) => {
        if (active) setResult({ detail });
      },
      (error: unknown) => {
        if (active) setResult({ error: userError(error, '暂时无法查看分析结果，请重试。') });
      },
    );
    return () => {
      active = false;
    };
  }, [
    read,
    assetId,
    includeKeyframes,
    status,
    transcriptStatus,
    segmentCount,
    shotCount,
    analysis.error,
  ]);
  return read ? result : { error: '当前宿主未接通素材详情' };
}
