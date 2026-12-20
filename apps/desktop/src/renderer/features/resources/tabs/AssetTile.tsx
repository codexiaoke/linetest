import { Fragment, useContext, useEffect, useState } from 'react';
import {
  isHostAsset,
  mediaTrackKind,
  TICKS_PER_SECOND,
  type AssetAnalysisStatus,
  type AssetRecord,
} from '@linetest/contracts';
import { Film02Icon, Image02Icon } from '@hugeicons/core-free-icons';
import { assetDuration, clearActiveTimelineDrag, writeTimelineDrag } from '../../../shared/model';
import { AssetReaderContext } from '../../../shared/state';
import { Icon } from '../../../shared/ui';
import { AssetAnalysisBadge, AssetAnalysisDetail } from '../components/AssetAnalysis';
import { ReferenceButton } from '../components/ReferenceButton';
import { MEDIA_TYPES, type ResourcePanelProps } from '../model/types';
import s from './AssetsTab.module.css';

export function isCaptureAsset(asset: AssetRecord): boolean {
  return (
    asset.kind === 'video' &&
    asset.location.kind === 'archived' &&
    asset.location.path.startsWith('assets/captures/')
  );
}

/** 读取缓存中的原始字节并展示静态图片或视频首帧缩略图；卸载或切换指纹时及时释放对象地址。 */
function AssetThumbnail({ asset }: { asset: AssetRecord }) {
  const cache = useContext(AssetReaderContext);
  const [url, setUrl] = useState<string>();
  const supported = asset.kind === 'image' || asset.kind === 'video';
  useEffect(() => {
    if (!cache || !supported || typeof URL === 'undefined' || !('createObjectURL' in URL)) return;
    let active = true;
    let created: string | undefined;
    void cache
      .get(asset)
      .blob()
      .then((blob) => {
        if (!active) return;
        created = URL.createObjectURL(blob);
        setUrl(created);
      })
      .catch(() => {});
    return () => {
      active = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [cache, asset, supported]);

  if (url && asset.kind === 'image')
    return <img draggable={false} className={s.media} src={url} alt="" />;
  if (url && asset.kind === 'video') {
    return (
      <video
        className={s.media}
        src={url + '#t=0.1'}
        muted
        playsInline
        preload="metadata"
        aria-hidden="true"
      />
    );
  }
  return (
    <span className={s.placeholder} aria-hidden="true">
      <Icon icon={asset.kind === 'video' ? Film02Icon : Image02Icon} size={20} />
    </span>
  );
}

export function AssetTile({
  asset,
  clipTitle,
  view,
  analysis,
  expanded,
  onToggle,
  send,
  openRecognitionSettings,
}: Pick<ResourcePanelProps, 'view' | 'send' | 'openRecognitionSettings'> & {
  asset: AssetRecord;
  clipTitle: string | undefined;
  analysis: AssetAnalysisStatus | undefined;
  expanded: boolean;
  onToggle: () => void;
}) {
  const editable = view.status === 'base';
  const fileName = asset.location.path.split(/[\\/]/).at(-1) || asset.id;
  const capture = isCaptureAsset(asset);
  const title = (capture ? clipTitle : undefined) ?? fileName;
  const preferredTrack = mediaTrackKind(asset.kind);
  const durationTicks = asset.durationTicks ?? 4 * TICKS_PER_SECOND;
  const needsLicense = !isHostAsset(asset) && asset.licenseStatus === 'unconfirmed';

  return (
    <Fragment>
      <article
        className={s.tile}
        draggable={editable && Boolean(preferredTrack)}
        onDragStart={(e) => {
          if (!editable || !preferredTrack) return;
          writeTimelineDrag(e.dataTransfer, {
            kind: 'asset',
            assetId: asset.id,
            title,
            preferredTrackKind: preferredTrack,
            durationTicks,
          });
        }}
        onDragEnd={() => clearActiveTimelineDrag()}
      >
        <div className={s.thumb}>
          <AssetThumbnail asset={asset} />
          <span className={s.kindTag} data-capture={capture || undefined}>
            {capture ? '录屏' : MEDIA_TYPES[asset.kind]}
          </span>
          {asset.durationTicks !== undefined && (
            <span className={s.duration}>{assetDuration(asset.durationTicks)}</span>
          )}
        </div>
        <div className={s.caption}>
          <strong title={title}>{title}</strong>
          {needsLicense && (
            <span className={s.licenseDot} title="授权待确认" aria-label="授权待确认" />
          )}
        </div>
        <ReferenceButton
          target={{ kind: 'asset', assetId: asset.id }}
          text={fileName}
          name={'素材 ' + title}
        />
        <AssetAnalysisBadge
          asset={asset}
          analysis={analysis}
          send={send}
          expanded={expanded}
          toggle={onToggle}
        />
      </article>
      {expanded && analysis?.status === 'done' && (
        <AssetAnalysisDetail
          key={asset.sha256}
          {...{ asset, view, send, analysis, openRecognitionSettings }}
        />
      )}
    </Fragment>
  );
}
