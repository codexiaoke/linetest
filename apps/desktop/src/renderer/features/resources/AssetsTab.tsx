import { createMediaClip, mediaTrackKind, type LicenseStatus } from '@linetest/contracts';
import { command, sourceText, timecode } from '../../shared/model';
import { Badge, Button, FieldLabel, Select } from '../../shared/ui';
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
const LICENSE_OPTIONS = Object.entries(LICENSES).map(([value, label]) => ({ value, label }));

/** 登记素材与片段出处均来自当前作品，授权状态沿用现有宿主命令修改。 */
export function AssetsTab({ view, send, tick }: ResourcePanelProps) {
  const clips = view.work.tracks.flatMap((track) =>
    track.clips.filter((clip) => clip.provenance.length),
  );
  const editable = view.status === 'base';
  return (
    <>
      <Button
        variant="primary"
        disabled={!editable}
        onClick={() => void send({ type: 'import_asset', insertAtTick: tick })}
      >
        导入素材
      </Button>
      {!clips.length && !view.work.assets.length && <p>暂无登记素材或片段出处</p>}
      {view.work.assets.length > 0 && <h3>登记素材</h3>}
      {view.work.assets.map((asset) => {
        const name = asset.location.path.split(/[\\/]/).at(-1) || asset.id;
        const kind = mediaTrackKind(asset.kind);
        const track = view.work.tracks.find((t) => t.kind === kind);
        return (
          <article className={ui.card} key={asset.id}>
            <div className={s.identity}>
              <Badge>{MEDIA_TYPES[asset.kind]}</Badge>
              <strong title={asset.location.path}>{name}</strong>
            </div>
            {asset.durationTicks !== undefined && <Badge>{timecode(asset.durationTicks)}</Badge>}
            <FieldLabel>
              授权状态
              <Select
                aria-label="授权状态"
                value={asset.licenseStatus}
                options={LICENSE_OPTIONS}
                disabled={view.status !== 'base'}
                onChange={(value) =>
                  void send(
                    command({
                      type: 'update_asset',
                      asset: { ...asset, licenseStatus: value as LicenseStatus },
                    }),
                  )
                }
              />
            </FieldLabel>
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
      {clips.length > 0 && <h3>片段出处</h3>}
      {clips.map((clip) => (
        <article className={ui.card} key={clip.id}>
          <strong>{clip.title || clip.id}</strong>
          {clip.provenance.map((p) => (
            <p key={p.id}>{sourceText(p.source)}</p>
          ))}
        </article>
      ))}
    </>
  );
}
