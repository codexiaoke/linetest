import { Fragment, useContext, useEffect, useState } from 'react';
import {
  createMediaClip,
  mediaTrackKind,
  TICKS_PER_SECOND,
  type AssetRecord,
} from '@linetest/contracts';
import { Add01Icon, Film02Icon, Image02Icon, RecordIcon } from '@hugeicons/core-free-icons';
import {
  clearActiveTimelineDrag,
  insertClipNonOverlapping,
  isMacPlatform,
  timecode,
  writeTimelineDrag,
} from '../../shared/model';
import { AssetReaderContext } from '../../shared/state';
import { Button, Icon, SegmentedControl } from '../../shared/ui';
import { AssetAnalysisBadge, AssetAnalysisDetail } from './AssetAnalysis';
import type { ResourcePanelProps } from './ResourcePanel';
import { VlogMontageEditor } from './VlogMontageEditor';
import { TranscriptSearch } from './TranscriptSearch';
import { OnlineMediaPanel } from './OnlineMediaPanel';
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

  if (url && asset.kind === 'image') return <img className={s.media} src={url} alt="" />;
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
  tick,
  onOpenCapture,
  plugins,
  assetAnalysis,
  openRecognitionSettings,
}: ResourcePanelProps) {
  const [expanded, setExpanded] = useState<string>();
  const [filter, setFilter] = useState<AssetFilter>('all');
  const [mode, setMode] = useState<'list' | 'montage'>('list');
  const hasVideo = view.work.assets.some((asset) => asset.kind === 'video');
  if (!hasVideo && mode === 'montage') setMode('list');
  const modes = hasVideo && (
    <div className={s.filter}>
      <SegmentedControl
        label="素材模式"
        value={mode}
        onChange={setMode}
        options={[
          { value: 'list', label: '素材列表' },
          { value: 'montage', label: 'Vlog 快剪' },
        ]}
      />
    </div>
  );
  if (hasVideo && mode === 'montage')
    return (
      <>
        {modes}
        <VlogMontageEditor
          key={view.work.metadata.id}
          {...{ view, send, assetAnalysis }}
          onApplied={() => setMode('list')}
        />
      </>
    );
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
      {modes}
      <TranscriptSearch {...{ view, tick, send, assetAnalysis }} />
      <div className={s.toolbar}>
        <Button
          variant="primary"
          disabled={!editable}
          onClick={() => void send({ type: 'import_asset', insertAtTick: tick })}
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
      {editable && <OnlineMediaPanel plugins={plugins} send={send} />}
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
      {!visible.length ? (
        <div className={s.emptyBox}>
          <span className={s.emptyIcon}>
            <Icon icon={filter === 'image' ? Image02Icon : Film02Icon} size={18} />
          </span>
          <p>
            {visualAssets.length
              ? '该分类下暂无素材'
              : captureSupported
                ? '暂无视频或图片素材，可导入本地文件或点击「拍演示」'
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
            const kind = mediaTrackKind(asset.kind);
            const track = view.work.tracks.find((t) => t.kind === kind);
            const durationTicks = asset.durationTicks ?? 4 * TICKS_PER_SECOND;
            const analysis = assetAnalysis?.[asset.id];
            return (
              <Fragment key={asset.id}>
                <article
                  className={s.tile}
                  draggable={editable && Boolean(track && kind)}
                  onDragStart={(e) => {
                    if (!editable || !track || !kind) return;
                    writeTimelineDrag(e.dataTransfer, {
                      kind: 'asset',
                      assetId: asset.id,
                      title,
                      preferredTrackKind: kind,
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
                      <span className={s.duration}>{timecode(asset.durationTicks)}</span>
                    )}
                    <Button
                      iconOnly
                      className={s.insertBtn}
                      aria-label={'插入时间轴：' + title}
                      title="插入时间轴"
                      disabled={!editable || !track || !kind}
                      onClick={() =>
                        track &&
                        kind &&
                        void insertClipNonOverlapping(
                          view,
                          send,
                          kind,
                          tick,
                          durationTicks,
                          (resolvedStart) =>
                            createMediaClip(
                              asset,
                              title,
                              resolvedStart,
                              crypto.randomUUID(),
                              crypto.randomUUID(),
                            ),
                          track.id,
                        )
                      }
                    >
                      <Icon icon={Add01Icon} size={13} />
                    </Button>
                  </div>
                  <div className={s.caption}>
                    <strong title={title + ' · ' + asset.location.path}>{title}</strong>
                    {asset.licenseStatus === 'unconfirmed' && (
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
                    {...{ asset, view, tick, send, analysis, openRecognitionSettings }}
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
