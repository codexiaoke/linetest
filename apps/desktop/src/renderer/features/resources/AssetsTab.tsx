import { Fragment, useContext, useEffect, useState } from 'react';
import {
  isHostAsset,
  mediaTrackKind,
  TICKS_PER_SECOND,
  type AssetRecord,
} from '@linetest/contracts';
import { Film02Icon, Image02Icon, RecordIcon } from '@hugeicons/core-free-icons';
import {
  assetDuration,
  clearActiveTimelineDrag,
  isMacPlatform,
  writeTimelineDrag,
} from '../../shared/model';
import { AssetReaderContext } from '../../shared/state';
import { Button, Icon, SegmentedControl } from '../../shared/ui';
import { AssetAnalysisBadge, AssetAnalysisDetail } from './AssetAnalysis';
import type { ResourcePanelProps } from './ResourcePanel';
import { TranscriptSearch } from './TranscriptSearch';
import { ReferenceButton } from './ReferenceButton';
import s from './AssetsTab.module.css';

const MEDIA_TYPES = {
  video: '视频',
  image: '图片',
  audio: '音频',
  font: '字体',
  image_sequence: '图像序列',
  model_3d: '3D 模型',
} as const;

type AssetFilter = 'all' | 'video' | 'image';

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

/** 素材抽屉以双列缩略图网格展示视觉素材与录屏；音频归入音频面板，授权与出处归入批注审校。 */
export function AssetsTab({
  view,
  send,
  onOpenCapture,
  assetAnalysis,
  openRecognitionSettings,
}: ResourcePanelProps) {
  const [expanded, setExpanded] = useState<string>();
  const [filter, setFilter] = useState<AssetFilter>('all');
  const editable = view.status === 'base';
  const captureSupported = isMacPlatform();

  // 反查时间轴片段标题，录屏优先显示可读窗口名而非随机哈希文件名。
  const clipTitles = new Map<string, string>();
  for (const track of view.work.tracks) {
    for (const clip of track.clips) {
      for (const take of clip.takes) {
        if (
          take.payload.kind === 'media' &&
          clip.title.trim() &&
          !clipTitles.has(take.payload.assetId)
        ) {
          clipTitles.set(take.payload.assetId, clip.title.trim());
        }
      }
    }
  }

  const visualAssets = view.work.assets.filter((asset) => asset.kind !== 'audio');
  const visible = visualAssets.filter((asset) => {
    if (filter === 'video') return asset.kind === 'video';
    if (filter === 'image') return asset.kind === 'image' || asset.kind === 'image_sequence';
    return true;
  });

  return (
    <>
      {view.work.assets.length > 0 && <TranscriptSearch {...{ view, assetAnalysis }} />}
      <div className={s.toolbar}>
        <Button
          variant="subtle"
          disabled={!editable}
          onClick={() => void send({ type: 'import_asset' })}
        >
          导入素材
        </Button>
        {onOpenCapture && (
          <Button
            variant="subtle"
            disabled={!editable || !captureSupported}
            title={captureSupported ? undefined : '单窗口录屏目前仅 macOS 可用'}
            onClick={onOpenCapture}
          >
            <Icon icon={RecordIcon} size={13} />
            {captureSupported ? '拍演示' : '拍演示（仅 macOS）'}
          </Button>
        )}
      </div>
      {visualAssets.length > 0 && (
        <div className={s.filter}>
          <SegmentedControl
            label="筛选素材类型"
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: '全部' },
              { value: 'video', label: '录屏与视频' },
              { value: 'image', label: '图片' },
            ]}
          />
        </div>
      )}
      {!visible.length ? (
        <div className={s.emptyBox}>
          <span className={s.emptyIcon}>
            <Icon icon={filter === 'image' ? Image02Icon : Film02Icon} size={18} />
          </span>
          <p>
            {visualAssets.length
              ? '该分类下暂无素材'
              : captureSupported
                ? '暂无视频或图片素材'
                : '暂无视频或图片素材，可导入本地视频或图片文件（单窗口录屏目前仅 macOS 可用）'}
          </p>
        </div>
      ) : (
        <div className={s.grid}>
          {visible.map((asset) => {
            const fileName = asset.location.path.split(/[\\/]/).at(-1) || asset.id;
            const capture =
              asset.kind === 'video' &&
              asset.location.kind === 'archived' &&
              asset.location.path.startsWith('assets/captures/');
            const title = (capture ? clipTitles.get(asset.id) : undefined) ?? fileName;
            const analysis = assetAnalysis?.[asset.id];
            const preferredTrack = mediaTrackKind(asset.kind);
            const durationTicks = asset.durationTicks ?? 4 * TICKS_PER_SECOND;
            return (
              <Fragment key={asset.id}>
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
                    {!isHostAsset(asset) && asset.licenseStatus === 'unconfirmed' && (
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
                    expanded={expanded === asset.id}
                    toggle={() => setExpanded(expanded === asset.id ? undefined : asset.id)}
                  />
                </article>
                {expanded === asset.id && analysis?.status === 'done' && (
                  <AssetAnalysisDetail
                    key={asset.sha256}
                    {...{ asset, send, analysis, openRecognitionSettings }}
                  />
                )}
              </Fragment>
            );
          })}
        </div>
      )}
    </>
  );
}
