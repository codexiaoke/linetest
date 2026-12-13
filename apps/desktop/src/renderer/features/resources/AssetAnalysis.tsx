import { useEffect, useState, type ReactNode } from 'react';
import { Alert02Icon } from '@hugeicons/core-free-icons';
import type {
  AssetAnalysisStatus,
  AssetRecord,
  AssetUnderstandingDetail,
  ShotComposition,
} from '@linetest/contracts';
import { userError, timecode } from '../../shared/model';
import { Button, Icon, ProgressBar, Switch } from '../../shared/ui';
import type { ResourcePanelProps } from './ResourcePanel';
import { TranscriptLines } from './AssetTranscript';
import { useAssetUnderstanding } from './useAssetUnderstanding';
import { ReferenceButton } from './ReferenceButton';
import s from './AssetAnalysis.module.css';

const stages = {
  shots: '镜头',
  keyframes: '关键帧',
  audio: '音频',
  transcript: '转写',
  quality: '画面质量',
  composition: '构图',
};
const issueLabels = {
  blurry: '画面模糊',
  dark: '画面过暗',
  overexposed: '画面过曝',
  shaky: '画面抖动',
  unusable: '疑似废片',
};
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
        : transcriptLabels[transcriptStatus];
    const prefix =
      asset.kind === 'video' && transcriptStatus !== 'not_applicable'
        ? analysis.shotCount + ' 个镜头 · '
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
    const stage = stages[analysis.stage];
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

function QualityBadge({ quality }: Pick<AssetUnderstandingDetail['shots'][number], 'quality'>) {
  if (!quality?.issues.length) return null;
  const label = quality.issues.map((issue) => issueLabels[issue]).join('、');
  return (
    <div
      className={s.quality}
      data-grade={quality.grade}
      role="img"
      aria-label={label}
      title={label}
    >
      <Icon icon={Alert02Icon} size={14} />
    </div>
  );
}

/** 释放替换、收起或切换作品前的 JPEG 对象地址。 */
function ShotImage({
  jpeg,
  index,
  retry,
  composition,
}: {
  jpeg: Uint8Array;
  index: number;
  retry: ReactNode;
  composition: ShotComposition | undefined;
}) {
  const [url, setUrl] = useState<string>();
  const [failedUrl, setFailedUrl] = useState<string>();
  useEffect(() => {
    const next = URL.createObjectURL(new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [jpeg]);
  if (url && failedUrl === url) return <span>关键帧不可用{retry}</span>;
  return (
    <div className={s.frame}>
      <div>
        <img
          draggable={false}
          src={url}
          alt={'镜头 ' + (index + 1)}
          onError={() => setFailedUrl(url)}
        />
        {composition && (
          <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
            {(['subjects', 'faces', 'text'] as const).map((kind) => (
              <g key={kind} className={s[kind]}>
                {composition[kind].map(({ x, y, width, height }, i) => (
                  <rect key={i} {...{ x, y, width, height }} vectorEffect="non-scaling-stroke" />
                ))}
              </g>
            ))}
          </svg>
        )}
      </div>
    </div>
  );
}

type DetailsProps = Pick<ResourcePanelProps, 'send' | 'openRecognitionSettings'> & {
  asset: AssetRecord;
  analysis: AssetAnalysisStatus;
};

function AssetDetailContent({
  asset,
  analysis,
  detail,
  send,
  openRecognitionSettings,
}: DetailsProps & { detail: AssetUnderstandingDetail }) {
  const [showBoxes, setShowBoxes] = useState(false);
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
      {detail.shots.length > 0 && (
        <>
          <h3>镜头</h3>
          {detail.shots.some((shot) => shot.composition && shot.jpeg) && (
            <div className={s.toggle}>
              <Switch aria-label="显示检测框" checked={showBoxes} onChange={setShowBoxes} />
              显示检测框
              {showBoxes && (
                <div className={s.legend}>
                  <span className={s.faces}>人脸</span>
                  <span className={s.subjects}>主体</span>
                  <span className={s.text}>文字</span>
                </div>
              )}
            </div>
          )}
          <ol className={s.shots} data-boxes={showBoxes}>
            {detail.shots.map((shot) => (
              <li key={shot.index}>
                {shot.jpeg ? (
                  <ShotImage
                    jpeg={shot.jpeg}
                    index={shot.index}
                    retry={retry}
                    composition={showBoxes ? shot.composition : undefined}
                  />
                ) : (
                  <span>关键帧不可用</span>
                )}
                <QualityBadge quality={shot.quality} />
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
          {transcript.status === 'failed' ? userError(transcript.error, '转写失败') : '转写失败'}{' '}
          {retry}
        </p>
      )}
      {status === 'no_audio' && <p>无声音</p>}
      {status === 'not_applicable' && <p>口播录音沿用原有对齐流程，不在此转写</p>}
      {transcript.status === 'done' && (
        <TranscriptLines asset={asset} lines={transcript.segments} />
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
