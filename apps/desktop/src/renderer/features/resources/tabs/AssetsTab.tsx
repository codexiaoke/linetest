import { useState } from 'react';
import type { AssetRecord } from '@linetest/contracts';
import { Film02Icon, Image02Icon, RecordIcon } from '@hugeicons/core-free-icons';
import { isMacPlatform, type ClipView, type WorkView } from '../../../shared/model';
import { Button, Icon, SegmentedControl } from '../../../shared/ui';
import { TranscriptSearch } from '../components/TranscriptSearch';
import type { ResourcePanelProps } from '../model/types';
import { AssetTile } from './AssetTile';
import s from './AssetsTab.module.css';

type AssetFilter = 'all' | 'video' | 'image';

/** 反查时间轴片段标题，录屏优先显示可读窗口名而非随机哈希文件名。 */
function registerMediaTitles(titles: Map<string, string>, clip: ClipView) {
  const title = clip.title.trim();
  if (!title) return;
  for (const take of clip.takes) {
    if (take.payload.kind === 'media' && !titles.has(take.payload.assetId)) {
      titles.set(take.payload.assetId, title);
    }
  }
}

function collectClipTitles(view: WorkView): Map<string, string> {
  const titles = new Map<string, string>();
  for (const track of view.work.tracks) {
    for (const clip of track.clips) registerMediaTitles(titles, clip);
  }
  return titles;
}

function matchesAssetFilter(asset: AssetRecord, filter: AssetFilter): boolean {
  if (filter === 'video') return asset.kind === 'video';
  if (filter === 'image') return asset.kind === 'image' || asset.kind === 'image_sequence';
  return true;
}

function emptyStateText(hasVisualAssets: boolean, captureSupported: boolean): string {
  if (hasVisualAssets) return '该分类下暂无素材';
  if (captureSupported) return '暂无视频或图片素材';
  return '暂无视频或图片素材，可导入本地视频或图片文件（单窗口录屏目前仅 macOS 可用）';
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

  const clipTitles = collectClipTitles(view);
  const visualAssets = view.work.assets.filter((asset) => asset.kind !== 'audio');
  const visible = visualAssets.filter((asset) => matchesAssetFilter(asset, filter));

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
          <p>{emptyStateText(visualAssets.length > 0, captureSupported)}</p>
        </div>
      ) : (
        <div className={s.grid}>
          {visible.map((asset) => (
            <AssetTile
              key={asset.id}
              asset={asset}
              clipTitle={clipTitles.get(asset.id)}
              editable={editable}
              analysis={assetAnalysis?.[asset.id]}
              expanded={expanded === asset.id}
              onToggle={() => setExpanded(expanded === asset.id ? undefined : asset.id)}
              send={send}
              openRecognitionSettings={openRecognitionSettings}
            />
          ))}
        </div>
      )}
    </>
  );
}
