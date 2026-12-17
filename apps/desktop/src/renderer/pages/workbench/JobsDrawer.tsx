import { useMemo, useState } from 'react';
import { FolderOpenIcon } from '@hugeicons/core-free-icons';
import type { JobRecord, WorkbenchSnapshot } from '@linetest/contracts';
import { Badge, Button, Dialog, Icon, ProgressBar, SegmentedControl } from '../../shared/ui';
import { userError, type Send } from '../../shared/model';
import styles from './JobsDrawer.module.css';

type JobFilter = 'all' | 'export' | 'other';

const STATUS_META = {
  queued: { label: '等待中', tone: 'warning' as const },
  running: { label: '进行中', tone: 'accent' as const },
  completed: { label: '已完成', tone: 'success' as const },
  failed: { label: '失败', tone: 'danger' as const },
  cancelled: { label: '已取消', tone: 'default' as const },
};

const KIND_LABELS: Record<JobRecord['kind'], string> = {
  export: '视频导出',
  generate: '素材生成',
  inspect_frames: '画面质检',
  ingest: '素材入库',
  prepare: '预处理',
};

function fileDisplayName(filePath: string): string {
  const parts = filePath.split(/[/\\]/).filter(Boolean);
  return parts.at(-1) ?? filePath;
}

/** 进行中与排队中任务始终置顶，其余历史任务按最新优先展示。 */
export function sortJobsForDisplay(jobs: readonly JobRecord[]): JobRecord[] {
  const running: JobRecord[] = [];
  const queued: JobRecord[] = [];
  const rest: JobRecord[] = [];
  for (const job of jobs) {
    if (job.state.status === 'running') running.push(job);
    else if (job.state.status === 'queued') queued.push(job);
    else rest.push(job);
  }
  return [...running, ...queued, ...rest.reverse()];
}

export function JobsDrawer({
  snapshot,
  send,
  close,
}: {
  snapshot: Pick<WorkbenchSnapshot, 'view' | 'jobs'>;
  send: Send;
  close: () => void;
}) {
  const [filter, setFilter] = useState<JobFilter>('all');
  const sorted = useMemo(() => sortJobsForDisplay(snapshot.jobs), [snapshot.jobs]);
  const exportCount = useMemo(() => sorted.filter((job) => job.kind === 'export').length, [sorted]);
  const otherCount = sorted.length - exportCount;
  const visible = useMemo(
    () =>
      sorted.filter((job) => {
        if (filter === 'export') return job.kind === 'export';
        if (filter === 'other') return job.kind !== 'export';
        return true;
      }),
    [sorted, filter],
  );
  const workTitle =
    snapshot.view.status !== 'empty' ? snapshot.view.work.metadata.title : undefined;

  return (
    <Dialog title="后台任务" size="medium" close={close}>
      <div className={styles.topBar}>
        {workTitle && (
          <span className={styles.workContext} title={workTitle}>
            当前作品 · {workTitle}
          </span>
        )}
        <SegmentedControl<JobFilter>
          label="任务筛选"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: `全部 ${sorted.length}` },
            { value: 'export', label: `视频导出 ${exportCount}` },
            { value: 'other', label: `其他 ${otherCount}` },
          ]}
        />
      </div>

      {visible.length === 0 ? (
        <div className={styles.empty}>
          <p>{sorted.length === 0 ? '当前作品暂无后台任务' : '此分类下暂无任务记录'}</p>
        </div>
      ) : (
        <div className={styles.list}>
          {visible.map((job) => {
            const status = STATUS_META[job.state.status];
            const isActive = job.state.status === 'running' || job.state.status === 'queued';
            const progress = job.state.status === 'running' ? job.state.progress : undefined;
            const percent = progress !== undefined ? Math.round(progress * 100) : 0;
            return (
              <article
                key={job.id}
                className={styles.card}
                data-active={isActive ? 'true' : undefined}
              >
                <div className={styles.cardHead}>
                  <div className={styles.titleBlock}>
                    <strong title={job.title}>{job.title}</strong>
                    <span className={styles.kindLabel}>{KIND_LABELS[job.kind]}</span>
                  </div>
                  <div className={styles.headRight}>
                    {progress !== undefined && <span className={styles.percent}>{percent}%</span>}
                    <Badge tone={status.tone}>{status.label}</Badge>
                  </div>
                </div>

                {progress !== undefined && <ProgressBar label={job.title} value={progress} />}

                {job.state.status === 'completed' && job.state.outputPath && (
                  <div className={styles.footerRow}>
                    <span className={styles.outputPath} title={job.state.outputPath}>
                      {fileDisplayName(job.state.outputPath)}
                    </span>
                    {job.kind === 'export' && (
                      <Button
                        size="xs"
                        variant="subtle"
                        onClick={() => void send({ type: 'reveal_exported_file', jobId: job.id })}
                      >
                        <Icon icon={FolderOpenIcon} size={13} />
                        定位文件
                      </Button>
                    )}
                  </div>
                )}

                {job.state.status === 'failed' && (
                  <p className={styles.errorText} role="alert">
                    {userError(job.state.message, '任务失败，请重试。')}
                  </p>
                )}

                {isActive && (
                  <div className={styles.footerRow}>
                    <span className={styles.subtleHint}>
                      {progress !== undefined ? '正在后台处理…' : '排队等待执行'}
                    </span>
                    <Button
                      size="xs"
                      variant="danger"
                      className={styles.cancelBtn}
                      onClick={() => void send({ type: 'cancel_job', jobId: job.id })}
                    >
                      取消任务
                    </Button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </Dialog>
  );
}
