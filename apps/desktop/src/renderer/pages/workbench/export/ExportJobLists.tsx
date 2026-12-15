import { ArrowUp01Icon, FolderOpenIcon, PlusSignIcon } from '@hugeicons/core-free-icons';
import type { JobRecord } from '@linetest/contracts';
import { userError, type Send } from '../../../shared/model';
import { Badge, Button, Icon, ProgressBar } from '../../../shared/ui';
import styles from '../ExportDialog.module.css';

const FINISHED_STATUS = {
  completed: { label: '已完成', tone: 'success' as const },
  failed: { label: '导出失败', tone: 'danger' as const },
  cancelled: { label: '已取消', tone: 'default' as const },
};

function fileDisplayName(filePath: string): string {
  const parts = filePath.split(/[/\\]/).filter(Boolean);
  return parts.at(-1) ?? filePath;
}

/** 拆分当前作品的导出任务为进行中/排队中与历史完成记录。 */
export function splitWorkExportJobs(jobs: readonly JobRecord[]) {
  const exportsOnly = jobs.filter((job) => job.kind === 'export');
  const running = exportsOnly.filter((job) => job.state.status === 'running');
  const queued = exportsOnly.filter((job) => job.state.status === 'queued');
  const finished = exportsOnly
    .filter((job) => job.state.status !== 'running' && job.state.status !== 'queued')
    .reverse();
  return { active: [...running, ...queued], finished };
}

/** 正在导出/排队中的任务卡片区。 */
export function ActiveExportSection({
  activeExports,
  showNewForm,
  onToggleNewForm,
  send,
}: {
  activeExports: readonly JobRecord[];
  showNewForm: boolean;
  onToggleNewForm: () => void;
  send: Send;
}) {
  return (
    <section className={styles.activeSection} aria-label="当前作品导出进度">
      <div className={styles.sectionHead}>
        <span>正在导出</span>
        <Badge tone="accent">{activeExports.length} 项进行中</Badge>
      </div>
      <div className={styles.jobStack}>
        {activeExports.map((job) => {
          const progress = job.state.status === 'running' ? job.state.progress : undefined;
          const percent = progress !== undefined ? Math.round(progress * 100) : 0;
          return (
            <article key={job.id} className={styles.activeCard}>
              <div className={styles.jobTopRow}>
                <div className={styles.jobTitleWrap}>
                  <strong title={job.title}>{job.title}</strong>
                  <Badge tone={progress !== undefined ? 'accent' : 'warning'}>
                    {progress !== undefined ? '导出中' : '排队中'}
                  </Badge>
                </div>
                {progress !== undefined && <span className={styles.percent}>{percent}%</span>}
              </div>
              {progress !== undefined ? (
                <ProgressBar label={job.title} value={progress} />
              ) : (
                <p className={styles.queueHint}>等待前序导出完成后自动开始</p>
              )}
              <div className={styles.activeFooter}>
                <span className={styles.subtleHint}>关闭此窗口不影响后台继续导出</span>
                <Button
                  size="xs"
                  variant="danger"
                  className={styles.cancelBtn}
                  onClick={() => void send({ type: 'cancel_job', jobId: job.id })}
                >
                  取消导出
                </Button>
              </div>
            </article>
          );
        })}
      </div>
      <Button
        type="button"
        variant="subtle"
        size="sm"
        className={styles.toggleFormBtn}
        aria-expanded={showNewForm}
        onClick={onToggleNewForm}
      >
        <Icon icon={showNewForm ? ArrowUp01Icon : PlusSignIcon} size={13} />
        {showNewForm ? '收起新导出配置' : '新建额外导出任务'}
      </Button>
    </section>
  );
}

/** 最近完成的导出记录列表（最多展示 3 条）。 */
export function RecentExportsSection({
  finishedExports,
  send,
}: {
  finishedExports: readonly JobRecord[];
  send: Send;
}) {
  const recentCompleted = finishedExports.slice(0, 3);
  if (recentCompleted.length === 0) return null;
  return (
    <section className={styles.recentSection} aria-label="当前作品导出记录">
      <div className={styles.sectionHead}>
        <span>当前作品最近导出</span>
        <span className={styles.subtleHint}>共 {finishedExports.length} 次</span>
      </div>
      <div className={styles.recentList}>
        {recentCompleted.map((job) => {
          const status =
            job.state.status === 'completed'
              ? FINISHED_STATUS.completed
              : job.state.status === 'failed'
                ? FINISHED_STATUS.failed
                : FINISHED_STATUS.cancelled;
          const outputPath = job.state.status === 'completed' ? job.state.outputPath : undefined;
          return (
            <article key={job.id} className={styles.recentItem}>
              <div className={styles.recentCopy}>
                <div className={styles.jobTitleWrap}>
                  <strong title={job.title}>{job.title}</strong>
                  <Badge tone={status.tone}>{status.label}</Badge>
                </div>
                {outputPath && (
                  <span className={styles.outputPath} title={fileDisplayName(outputPath)}>
                    {fileDisplayName(outputPath)}
                  </span>
                )}
                {job.state.status === 'failed' && (
                  <span className={styles.statusError} role="alert">
                    {userError(job.state.message, '导出失败，请重试。')}
                  </span>
                )}
              </div>
              {outputPath && (
                <Button
                  size="xs"
                  variant="subtle"
                  onClick={() => void send({ type: 'reveal_exported_file', jobId: job.id })}
                >
                  <Icon icon={FolderOpenIcon} size={13} />
                  定位文件
                </Button>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
