import { useEffect, useState, type ReactNode } from 'react';
import { Alert02Icon } from '@hugeicons/core-free-icons';
import type { AssetRecord, AssetUnderstandingDetail, ShotComposition } from '@linetest/contracts';
import { timecode } from '../../../shared/model';
import { Icon, Switch } from '../../../shared/ui';
import { ReferenceButton } from './ReferenceButton';
import s from './AssetAnalysis.module.css';

const ISSUE_LABELS = {
  blurry: '画面模糊',
  dark: '画面过暗',
  overexposed: '画面过曝',
  shaky: '画面抖动',
  unusable: '疑似废片',
};

function QualityBadge({ quality }: Pick<AssetUnderstandingDetail['shots'][number], 'quality'>) {
  if (!quality?.issues.length) return null;
  const label = quality.issues.map((issue) => ISSUE_LABELS[issue]).join('、');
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

/** 镜头关键帧条，支持可选叠加构图检测框与质量告警角标。 */
export function AssetShotList({
  asset,
  shots,
  retry,
}: {
  asset: AssetRecord;
  shots: AssetUnderstandingDetail['shots'];
  retry: ReactNode;
}) {
  const [showBoxes, setShowBoxes] = useState(false);
  if (!shots.length) return null;
  const assetName = asset.location.path.split(/[\\/]/).at(-1) || '未命名素材';
  return (
    <>
      <h3>镜头</h3>
      {shots.some((shot) => shot.composition && shot.jpeg) && (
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
        {shots.map((shot) => (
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
              text={assetName}
              name={'镜头 ' + (shot.index + 1)}
            />
          </li>
        ))}
      </ol>
      {shots.some((shot) => !shot.jpeg) && retry}
    </>
  );
}
