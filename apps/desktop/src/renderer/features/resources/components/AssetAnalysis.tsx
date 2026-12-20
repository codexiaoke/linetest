import type {
  AssetAnalysisStatus,
  AssetRecord,
  AssetUnderstandingDetail,
} from '@linetest/contracts';
import { userError } from '../../../shared/model';
import { Button, ProgressBar } from '../../../shared/ui';
import type { ResourcePanelProps } from '../model/types';
import { useAssetUnderstanding } from '../model/useAssetUnderstanding';
import { AssetShotList } from './AssetShotList';
import { TranscriptLines } from './AssetTranscript';
import s from './AssetAnalysis.module.css';

const STAGES = {
  shots: '镜头',
  keyframes: '关键帧',
  audio: '音频',
  transcript: '转写',
  quality: '画面质量',
  composition: '构图',
};

const TRANSCRIPT_LABELS = {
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
}: Pick<ResourcePanelProps, 'send'> & {
  asset: AssetRecord;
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
        : TRANSCRIPT_LABELS[transcriptStatus];
    const prefix =
      asset.kind === 'video' && transcriptStatus !== 'not_applicable'
        ? analysis.shotCount + ' 镜头 · '
        : '';
    content = (
      <Button
        size="xs"
        variant="subtle"
        title={prefix + suffix}
        aria-expanded={expanded}
        onClick={toggle}
      >
        <span>{prefix + suffix}</span>
      </Button>
    );
  } else if (status === 'queued') content = '排队分析';
  else if (status === 'running' && analysis.stage) {
    const stage = STAGES[analysis.stage];
    content = (
      <>
        {stage}
        <ProgressBar label={stage} value={analysis.progress} />
      </>
    );
  }
  if (analysis.error) {
    content = (
      <>
        {content}
        {userError(analysis.error, '分析失败，请重试。')}{' '}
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

type DetailsProps = Pick<ResourcePanelProps, 'view' | 'send' | 'openRecognitionSettings'> & {
  asset: AssetRecord;
  analysis: AssetAnalysisStatus;
};

function AssetDetailContent({
  asset,
  analysis,
  detail,
  view,
  send,
  openRecognitionSettings,
}: DetailsProps & { detail: AssetUnderstandingDetail }) {
  const transcript = detail.transcript;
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
      <AssetShotList asset={asset} shots={detail.shots} retry={retry} />
      <h3>逐句转写</h3>
      {status === 'transcribing' && <p>正在转写…</p>}
      {status === 'not_configured' && (
        <>
          <p>开启语音识别后可自动生成逐句字幕与口播精剪</p>
          <Button
            size="xs"
            variant="primary"
            disabled={!openRecognitionSettings}
            onClick={openRecognitionSettings}
          >
            配置语音识别
          </Button>
        </>
      )}
      {status === 'awaiting_consent' && (
        <>
          <p>该素材的音轨将发送到你在「语音识别」里配置的云端识别服务</p>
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
          {transcript.status === 'failed' ? userError(transcript.error, '转写失败') : '转写失败'}{' '}
          {retry}
        </p>
      )}
      {status === 'no_audio' && <p>无声音</p>}
      {status === 'not_applicable' && <p>口播录音沿用原有对齐流程，不在此转写</p>}
      {transcript.status === 'done' && (
        <TranscriptLines
          asset={asset}
          lines={transcript.segments}
          cleanSegments={detail.cleanSegments}
          work={view.work}
        />
      )}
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
