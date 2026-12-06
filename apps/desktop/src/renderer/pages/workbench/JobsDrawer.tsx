import { Badge, Button, Dialog, FieldLabel, ProgressBar } from '../../shared/ui';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../shared/model';

import { primitives as s } from '../../shared/styles';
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
            <Badge>{names[job.state.status]}</Badge>
            {job.state.status === 'running' && (
              <FieldLabel>
                进度 {Math.round(job.state.progress * 100)}%
                <ProgressBar label={job.title} value={job.state.progress} />
              </FieldLabel>
            )}
            {job.state.status === 'completed' && <p>{job.state.outputPath}</p>}
            {job.state.status === 'failed' && <p role="alert">{job.state.message}</p>}
            {['queued', 'running'].includes(job.state.status) && (
              <Button onClick={() => void send({ type: 'cancel_job', jobId: job.id })}>
                取消任务
              </Button>
            )}
          </article>
        ))}
      </div>
    </Dialog>
  );
}
