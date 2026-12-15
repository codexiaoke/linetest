import type { AssetRecord, LicenseStatus } from '@linetest/contracts';
import {
  clockTime,
  command,
  sourceText,
  timecode,
  type ClipView,
  type Send,
  type WorkView,
} from '../../../shared/model';
import { Badge, Button, FieldLabel, Select } from '../../../shared/ui';
import { primitives as ui } from '../../../shared/styles';
import { MEDIA_TYPES } from '../model/types';
import s from './NotesTab.module.css';

const LICENSES = {
  unconfirmed: '待确认',
  owned: '自有',
  licensed: '已授权',
  restricted: '受限',
} as const;
const LICENSE_OPTIONS = Object.entries(LICENSES).map(([value, label]) => ({ value, label }));

/** 审校视图中的素材授权状态与片段出处清单。 */
export function NotesAuditSection({
  assets,
  provenanceClips,
  timings,
  editable,
  select,
  send,
}: {
  assets: readonly AssetRecord[];
  provenanceClips: readonly ClipView[];
  timings: ReadonlyMap<string, WorkView['timeline']['clips'][number]>;
  editable: boolean;
  select: (id: string, frame: number) => void;
  send: Send;
}) {
  return (
    <>
      {!assets.length && !provenanceClips.length && <p>暂无登记素材授权或片段出处</p>}
      {assets.length > 0 && <h3>素材授权</h3>}
      {assets.map((asset) => {
        const name = asset.location.path.split(/[\\/]/).at(-1) || asset.id;
        return (
          <article className={ui.card} key={asset.id}>
            <div className={s.identity}>
              <Badge>{MEDIA_TYPES[asset.kind]}</Badge>
              <strong title={name}>{name}</strong>
            </div>
            <FieldLabel>
              授权状态
              <Select
                aria-label="授权状态"
                value={asset.licenseStatus}
                options={LICENSE_OPTIONS}
                disabled={!editable}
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
        );
      })}
      {provenanceClips.length > 0 && <h3>片段出处</h3>}
      {provenanceClips.map((item) => {
        const timing = timings.get(item.id);
        return (
          <article className={ui.card} key={item.id}>
            <div className={s.actions}>
              <strong>{item.title || item.id}</strong>
              {timing && (
                <Button
                  size="xs"
                  className={s.time}
                  title={timecode(timing.range.startTick)}
                  onClick={() => select(item.id, timing.startFrame)}
                >
                  {clockTime(timing.range.startTick)}
                </Button>
              )}
            </div>
            {item.provenance.map((p) => (
              <p key={p.id}>{sourceText(p.source)}</p>
            ))}
          </article>
        );
      })}
    </>
  );
}
