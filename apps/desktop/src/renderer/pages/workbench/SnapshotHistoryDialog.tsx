import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../shared/model/workbench-view';
import { Dialog } from '../../shared/ui';
import s from '../../shared/styles/primitives.module.css';
export function SnapshotHistoryDialog({
  snapshot,
  send,
  close,
}: {
  snapshot: WorkbenchSnapshot;
  send: Send;
  close: () => void;
}) {
  const base = snapshot.view.status === 'base';
  return (
    <Dialog close={close} title="历史快照">
      <form
        className={s.row}
        onSubmit={async (e) => {
          e.preventDefault();
          const f = e.currentTarget;
          if (
            await send({
              type: 'create_snapshot',
              label: String(new FormData(f).get('label')).trim(),
            })
          )
            f.reset();
        }}
      >
        <input name="label" required aria-label="快照名称" placeholder="快照名称" />
        <button disabled={!base}>保存快照</button>
      </form>
      {!snapshot.snapshots.length && <p>暂无历史快照</p>}
      {snapshot.snapshots.map((item) => (
        <article key={item.id} className={s.card}>
          <strong>{item.label}</strong>
          <small>{new Date(item.createdAt).toLocaleString()}</small>
          <button
            disabled={!base}
            onClick={() => void send({ type: 'restore_snapshot', snapshotId: item.id })}
          >
            恢复快照
          </button>
        </article>
      ))}
    </Dialog>
  );
}
