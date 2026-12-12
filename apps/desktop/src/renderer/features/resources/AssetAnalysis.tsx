import { useEffect, useState, type ReactNode } from 'react';
import type { AssetAnalysisStatus, AssetUnderstandingDetail } from '@linetest/contracts';
import { timecode } from '../../shared/model';
import { Button, ProgressBar } from '../../shared/ui';
import type { ResourcePanelProps } from './ResourcePanel';
import { TranscriptLines, type AssetEditProps } from './AssetTranscript';
import { useAssetUnderstanding } from './useAssetUnderstanding';
import { TalkingHeadEditor } from './TalkingHeadEditor';
import { ReferenceButton } from './ReferenceButton';
import s from './AssetAnalysis.module.css';

const stages = { shots: '镜头', keyframes: '关键帧', audio: '音频', transcript: '转写' };
const transcriptLabels = {
  transcribing: '转写中',
  no_audio: '无声音',
  not_configured: '未配置识别',
  awaiting_consent: '待确认转写',
  failed: '转写失败',
  not_applicable: '仅音频统计',
};

/** 只显示主进程已报告的状态，已完成项允许展开读取。 */
export function AssetAnalysisBadge({
  asset,
  analysis,
  send,
  expanded,
  toggle,
}: Pick<AssetEditProps, 'asset' | 'send'> & {
  analysis: AssetAnalysisStatus | undefined;
  expanded: boolean;
  toggle: () => void;
}) {
  if (!analysis || analysis.status === 'skipped') return null;
  const { status, transcriptStatus } = analysis;
  let content;
  if (status === 'done' && transcriptStatus) {
    const suffix =
      transcriptStatus === 'done'
        ? analysis.segmentCount + ' 句'
        : transcriptLabels[transcriptStatus];
    const prefix =
      asset.kind === 'video' && transcriptStatus !== 'not_applicable'
        ? analysis.shotCount + ' 个镜头 · '
        : '';
    content = (
      <Button size="xs" variant="subtle" aria-expanded={expanded} onClick={toggle}>
        {prefix + suffix}
      </Button>
    );
  } else if (status === 'queued') content = '排队分析';
  else if (status === 'running' && analysis.stage) {
    const stage = stages[analysis.stage];
    content = (
      <>
        {stage}
        <ProgressBar label={stage} value={analysis.progress} />
      </>
    );
  } else if (status === 'failed' || status === 'unsupported') {
    content = (
      <>
        {analysis.error}{' '}
        <Button
          size="xs"
          onClick={() => void send({ type: 'retry_asset_analysis', assetId: asset.id })}
        >
          重试
        </Button>
      </>
    );
  }
  return <div className={s.badge}>{content}</div>;
}

/** 释放替换、收起或切换作品前的 JPEG 对象地址。 */
function ShotImage({ jpeg, index, retry }: { jpeg: Uint8Array; index: number; retry: ReactNode }) {
  const [url, setUrl] = useState<string>();
  const [failedUrl, setFailedUrl] = useState<string>();
  useEffect(() => {
    const next = URL.createObjectURL(new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [jpeg]);
  if (url && failedUrl === url) return <span>关键帧不可用{retry}</span>;
  return <img src={url} alt={'镜头 ' + (index + 1)} onError={() => setFailedUrl(url)} />;
}

type DetailsProps = AssetEditProps &
  Pick<ResourcePanelProps, 'openRecognitionSettings'> & { analysis: AssetAnalysisStatus };

function AssetDetailContent({
  asset,
  analysis,
  detail,
  view,
  send,
  tick,
  openRecognitionSettings,
}: DetailsProps & { detail: AssetUnderstandingDetail }) {
  const [editing, setEditing] = useState(false);
  const transcript = detail.transcript;
  const canEdit =
    asset.kind === 'video' && transcript.status === 'done' && analysis.transcriptStatus === 'done';
  const status = analysis.transcriptStatus ?? transcript.status;
  const retry = (
    <Button
      size="xs"
      onClick={() => void send({ type: 'retry_asset_analysis', assetId: asset.id })}
    >
      重试
    </Button>
  );
  return (
    <>
      {detail.shots.length > 0 && (
        <>
          <h3>镜头</h3>
          <ol className={s.shots}>
            {detail.shots.map((shot) => (
              <li key={shot.index}>
                {shot.jpeg ? (
                  <ShotImage jpeg={shot.jpeg} index={shot.index} retry={retry} />
                ) : (
                  <span>关键帧不可用</span>
                )}
                <time>{timecode(shot.startTick)}</time>
                <ReferenceButton
                  target={{ kind: 'shot', assetId: asset.id, shotIndex: shot.index }}
                  text={asset.location.path.split(/[\\/]/).at(-1) || '未命名素材'}
                  name={'镜头 ' + (shot.index + 1)}
                />
              </li>
            ))}
          </ol>
          {detail.shots.some((shot) => !shot.jpeg) && retry}
        </>
      )}
      <h3>逐句转写</h3>
      {status === 'transcribing' && <p>正在转写…</p>}
      {status === 'not_configured' && (
        <>
          <p>尚未配置语音识别</p>
          <Button size="xs" disabled={!openRecognitionSettings} onClick={openRecognitionSettings}>
            设置 → 语音识别
          </Button>
        </>
      )}
      {status === 'awaiting_consent' && (
        <>
          <p>该素材的音轨将发送到你在『扩展能力』里配置的云端识别服务</p>
          <Button
            size="xs"
            onClick={() => void send({ type: 'transcribe_asset', assetId: asset.id })}
          >
            发送音轨并识别
          </Button>
        </>
      )}
      {status === 'failed' && (
        <p>
          {transcript.status === 'failed' ? transcript.error : '转写失败'} {retry}
        </p>
      )}
      {status === 'no_audio' && <p>无声音</p>}
      {status === 'not_applicable' && <p>口播录音沿用原有对齐流程，不在此转写</p>}
      {canEdit && (
        <div className={s.mode} role="group" aria-label="转写模式">
          <Button
            size="xs"
            variant={!editing ? 'subtle' : 'ghost'}
            aria-pressed={!editing}
            onClick={() => setEditing(false)}
          >
            逐句列表
          </Button>
          <Button
            size="xs"
            variant={editing ? 'subtle' : 'ghost'}
            aria-pressed={editing}
            onClick={() => setEditing(true)}
          >
            文字精剪
          </Button>
        </div>
      )}
      {transcript.status === 'done' &&
        (canEdit && editing ? (
          <TalkingHeadEditor asset={asset} view={view} send={send} lines={transcript.segments} />
        ) : (
          <TranscriptLines
            asset={asset}
            view={view}
            send={send}
            tick={tick}
            lines={transcript.segments}
          />
        ))}
    </>
  );
}

/** 两种素材列表共享同一份已登记素材详情。 */
export function AssetAnalysisDetail(props: DetailsProps) {
  const result = useAssetUnderstanding(props.asset.id, props.analysis, true);
  return (
    <section className={s.detail} aria-label="素材详情">
      {!result && '正在读取素材详情…'}
      {result &&
        ('error' in result ? (
          <p role="alert">{result.error}</p>
        ) : (
          <AssetDetailContent {...props} detail={result.detail} />
        ))}
    </section>
  );
}
