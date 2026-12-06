import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../shared/model/workbench-view';
import { Dialog } from '../../shared/ui';
import s from '../../shared/styles/primitives.module.css';
export function JobsDrawer({
  snapshot,
  send,
  close,
}: {
  snapshot: WorkbenchSnapshot;
  send: Send;
  close: () => void;
}) {
  const names = {
    queued: '等待中',
    running: '进行中',
    completed: '已完成',
    failed: '失败',
    cancelled: '已取消',
  };
  return (
    <Dialog title="后台任务" close={close}>
      <div className={s.list}>
        {!snapshot.jobs.length && <p>暂无后台任务</p>}
        {snapshot.jobs.map((job) => (
          <article key={job.id} className={s.card}>
            <strong>{job.title}</strong>
            <span className={s.badge}>{names[job.state.status]}</span>
            {job.state.status === 'running' && (
              <label>
                进度 {Math.round(job.state.progress * 100)}%
                <progress max={1} value={job.state.progress} />
              </label>
            )}
            {job.state.status === 'completed' && <p>{job.state.outputPath}</p>}
            {job.state.status === 'failed' && <p role="alert">{job.state.message}</p>}
            {['queued', 'running'].includes(job.state.status) && (
              <button onClick={() => void send({ type: 'cancel_job', jobId: job.id })}>
                取消任务
              </button>
            )}
          </article>
        ))}
      </div>
    </Dialog>
  );
}
