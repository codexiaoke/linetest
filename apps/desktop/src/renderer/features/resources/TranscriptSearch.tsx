import { useState } from 'react';
import {
  normalizeTranscriptText,
  type AssetAnalysisStatus,
  type AssetRecord,
} from '@linetest/contracts';
import { TextField } from '../../shared/ui';
import type { ResourcePanelProps } from './ResourcePanel';
import { TranscriptLines } from './AssetTranscript';
import { useAssetUnderstanding } from './useAssetUnderstanding';
import s from './AssetAnalysis.module.css';

function SearchGroup({
  analysis,
  needle,
  asset,
}: {
  asset: AssetRecord;
  analysis: AssetAnalysisStatus;
  needle: string;
}) {
  const result = useAssetUnderstanding(asset.id, analysis, false);
  const title = asset.location.path.split(/[\\/]/).at(-1) || asset.id;
  if (!result) return <p>正在搜索{title}…</p>;
  if ('error' in result)
    return (
      <p role="alert">
        {title} · {result.error}
      </p>
    );
  const transcript = result.detail.transcript;
  const lines =
    transcript.status === 'done'
      ? transcript.segments.flatMap((line, segmentIndex) =>
          normalizeTranscriptText(line.text).includes(needle) ? [{ ...line, segmentIndex }] : [],
        )
      : [];
  if (!lines.length) return null;
  return (
    <section aria-label={title}>
      <h3>{title}</h3>
      <TranscriptLines asset={asset} lines={lines} />
    </section>
  );
}

/** 覆盖率与导演检索口径一致，分母包含尚未分析及跳过的全部视听素材。 */
export function TranscriptSearch({
  view,
  assetAnalysis,
}: Pick<ResourcePanelProps, 'view' | 'assetAnalysis'>) {
  const [query, setQuery] = useState('');
  const needle = normalizeTranscriptText(query);
  const media = view.work.assets.filter(
    (asset) => asset.kind === 'audio' || asset.kind === 'video',
  );
  const ready = media.flatMap((asset) => {
    const analysis = assetAnalysis?.[asset.id];
    if (
      analysis?.status !== 'done' ||
      (analysis.transcriptStatus !== 'done' &&
        !(analysis.transcriptStatus === 'transcribing' && analysis.segmentCount > 0))
    )
      return [];
    return [{ asset, analysis }];
  });
  return (
    <section className={s.search} aria-label="台词搜索">
      <TextField
        type="search"
        aria-label="搜索台词"
        placeholder="搜索台词"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <small>
        已转写 {ready.length} / {media.length} 个视听素材
      </small>
      {needle && (
        <div className={s.results}>
          {ready.map(({ asset, analysis }) => (
            <SearchGroup key={asset.id + asset.sha256} {...{ asset, analysis, needle }} />
          ))}
          <p className={s.noMatches}>没有匹配的台词</p>
        </div>
      )}
      {query && !needle && <p>请输入空白和标点以外的文字</p>}
    </section>
  );
}
