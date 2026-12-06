import type { LicenseStatus } from '@linetest/contracts';
import { command, timecode } from '../../shared/model/workbench-view';
import type { ResourcePanelProps } from './ResourcePanel';
import ui from '../../shared/styles/primitives.module.css';
export function AssetsNotesTab({ view, clip, send, tick }: ResourcePanelProps) {
  const licenses: Record<LicenseStatus, string> = {
    unconfirmed: '待确认',
    owned: '自有',
    licensed: '已授权',
    restricted: '受限',
  };
  return (
    <fieldset disabled={view.status === 'preview'}>
      <h3>素材 · {view.work.assets.length}</h3>
      {!view.work.assets.length && <p>尚无登记素材</p>}
      {view.work.assets.map((a) => (
        <article className={ui.card} key={a.id}>
          <p>{a.location.path}</p>
          <label>
            授权状态
            <select
              value={a.licenseStatus}
              onChange={(e) =>
                void send(
                  command({
                    type: 'update_asset',
                    asset: { ...a, licenseStatus: e.target.value as LicenseStatus },
                  }),
                )
              }
            >
              {Object.entries(licenses).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </article>
      ))}
      <h3>创作者批注</h3>
      <form
        className={ui.form}
        onSubmit={async (e) => {
          e.preventDefault();
          const f = e.currentTarget,
            text = String(new FormData(f).get('note')).trim();
          if (
            text &&
            (await send(
              command({
                type: 'add_annotation',
                annotation: {
                  id: crypto.randomUUID(),
                  atTick: tick,
                  text,
                  status: 'open',
                  ...(clip ? { clipId: clip.id } : {}),
                },
              }),
            ))
          )
            f.reset();
        }}
      >
        <textarea name="note" required aria-label="批注内容" placeholder="在当前播放头添加批注…" />
        <button>添加批注 · {timecode(tick)}</button>
      </form>
      {view.work.annotations.map((a) => (
        <article key={a.id} className={ui.card}>
          <span className={ui.mono}>{timecode(a.atTick)}</span>
          <p>{a.text}</p>
          <button
            onClick={() =>
              void send(
                command({
                  type: 'update_annotation',
                  annotation: { ...a, status: a.status === 'open' ? 'resolved' : 'open' },
                }),
              )
            }
          >
            {a.status === 'open' ? '标为已解决' : '重新打开'}
          </button>
        </article>
      ))}
    </fieldset>
  );
}
