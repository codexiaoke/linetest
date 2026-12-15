import { useState } from 'react';
import {
  normalizeTranscriptText,
  type AssetAnalysisStatus,
  type AssetRecord,
} from '@linetest/contracts';
import { TextField } from '../../../shared/ui';
import type { ResourcePanelProps } from '../model/types';
import { useAssetUnderstanding } from '../model/useAssetUnderstanding';
import { TranscriptLines } from './AssetTranscript';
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

/** 快照只区分转写适用性，不能从音轨推断人声。宿主归档的合成音频和提取原声不重复统计。 */
export function isTranscribable(asset: AssetRecord, analysis: AssetAnalysisStatus | undefined) {
  if (asset.kind !== 'audio' && asset.kind !== 'video') return false;
  if (
    asset.kind === 'audio' &&
    asset.location.kind === 'archived' &&
    (asset.location.path.startsWith('assets/generated/') ||
      /^assets\/(?:tts|bgm|sfx|voice-extract)-/.test(asset.location.path))
  )
    return false;
  const status = analysis?.transcriptStatus;
  return (
    analysis?.status === 'done' &&
    status !== undefined &&
    status !== 'no_audio' &&
    status !== 'not_applicable'
  );
}

/** 已有转写的素材在补转写期间仍可搜索。 */
export function TranscriptSearch({
  view,
  assetAnalysis,
}: Pick<ResourcePanelProps, 'view' | 'assetAnalysis'>) {
  const [query, setQuery] = useState('');
  const needle = normalizeTranscriptText(query);
  const media = view.work.assets.filter((asset) =>
    isTranscribable(asset, assetAnalysis?.[asset.id]),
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
      {media.length > 0 && (
        <small>
          已转写 {ready.length} / {media.length} 个视听素材
        </small>
      )}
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
