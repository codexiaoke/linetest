import { useState } from 'react';
import { createMediaClip, mediaTrackKind } from '@linetest/contracts';
import { RecordIcon } from '@hugeicons/core-free-icons';
import { command, timecode } from '../../shared/model';
import { Badge, Button, Icon, SegmentedControl } from '../../shared/ui';
import { primitives as ui } from '../../shared/styles';
import type { ResourcePanelProps } from './ResourcePanel';
import s from './AssetsTab.module.css';

const LICENSES = {
  unconfirmed: '待确认',
  owned: '自有',
  licensed: '已授权',
  restricted: '受限',
} as const;
const MEDIA_TYPES = {
  video: '视频',
  image: '图片',
  audio: '音频',
  font: '字体',
  image_sequence: '图像序列',
} as const;

type AssetFilter = 'all' | 'video' | 'image';

/** 素材抽屉聚焦视觉素材与录屏；音频归入音频面板，出处与授权维护归入批注审校。 */
export function AssetsTab({ view, send, tick, onOpenCapture }: ResourcePanelProps) {
  const [filter, setFilter] = useState<AssetFilter>('all');
  const editable = view.status === 'base';
  const visualAssets = view.work.assets.filter((asset) => asset.kind !== 'audio');
  const visible = visualAssets.filter((asset) => {
    if (filter === 'video') return asset.kind === 'video';
    if (filter === 'image') return asset.kind === 'image' || asset.kind === 'image_sequence';
    return true;
  });
  return (
    <>
      <div className={s.toolbar}>
        <Button
          variant="primary"
          disabled={!editable}
          onClick={() => void send({ type: 'import_asset', insertAtTick: tick })}
        >
          导入素材
        </Button>
        {onOpenCapture && (
          <Button variant="subtle" disabled={!editable} onClick={onOpenCapture}>
            <Icon icon={RecordIcon} size={13} />
            拍演示
          </Button>
        )}
      </div>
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
      {!visible.length && (
        <p className={s.empty}>
          {visualAssets.length
            ? '该分类下暂无素材'
            : '暂无视频或图片素材，可导入本地文件或点击「拍演示」录制窗口'}
        </p>
      )}
      {visible.map((asset) => {
        const name = asset.location.path.split(/[\\/]/).at(-1) || asset.id;
        const capture =
          asset.kind === 'video' &&
          asset.location.kind === 'archived' &&
          asset.location.path.startsWith('assets/captures/');
        const kind = mediaTrackKind(asset.kind);
        const track = view.work.tracks.find((t) => t.kind === kind);
        return (
          <article className={ui.card} key={asset.id}>
            <div className={s.identity}>
              <Badge tone={capture ? 'accent' : 'default'}>
                {capture ? '录屏' : MEDIA_TYPES[asset.kind]}
              </Badge>
              <strong title={asset.location.path}>{name}</strong>
            </div>
            <div className={s.meta}>
              {asset.durationTicks !== undefined && <Badge>{timecode(asset.durationTicks)}</Badge>}
              <Badge tone={asset.licenseStatus === 'unconfirmed' ? 'warning' : 'default'}>
                {LICENSES[asset.licenseStatus]}
              </Badge>
            </div>
            <Button
              size="xs"
              variant="subtle"
              disabled={!editable || !track}
              onClick={() =>
                track &&
                void send(
                  command({
                    type: 'add_clip',
                    trackId: track.id,
                    clip: createMediaClip(
                      asset,
                      name,
                      tick,
                      crypto.randomUUID(),
                      crypto.randomUUID(),
                    ),
                  }),
                )
              }
            >
              插入时间轴
            </Button>
          </article>
        );
      })}
    </>
  );
}
