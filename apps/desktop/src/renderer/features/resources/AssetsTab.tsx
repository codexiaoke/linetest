import type { LicenseStatus } from '@linetest/contracts';
import { command, sourceText } from '../../shared/model';
import { Badge, FieldLabel, Select } from '../../shared/ui';
import { primitives as ui } from '../../shared/styles';
import type { ResourcePanelProps } from './ResourcePanel';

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
export function AssetsTab({ view, send }: ResourcePanelProps) {
  const clips = view.work.tracks.flatMap((track) =>
    track.clips.filter((clip) => clip.provenance.length),
  );
  if (!clips.length && !view.work.assets.length) return <p>暂无登记素材或片段出处</p>;
  return (
    <>
      {view.work.assets.length > 0 && <h3>登记素材</h3>}
      {view.work.assets.map((asset) => (
        <article className={ui.card} key={asset.id}>
          <Badge>{MEDIA_TYPES[asset.kind]}</Badge>
          <p>{asset.location.path}</p>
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
        </article>
      ))}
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
