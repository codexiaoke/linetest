import { useContext, useEffect, useMemo, useState } from 'react';
import { ArrowUp01Icon, FolderOpenIcon, PlusSignIcon } from '@hugeicons/core-free-icons';
import {
  assetLicenseWarnings,
  FPS_PRESETS,
  type AspectRatio,
  type ExportPreflight,
  type JobRecord,
} from '@linetest/contracts';
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  Disclosure,
  FieldLabel,
  Icon,
  ProgressBar,
  Select,
  Switch,
  TextField,
} from '../../shared/ui';
import { userError, type WorkView, type Send, timecode, viewport } from '../../shared/model';
import { SceneBridgeContext } from '../../shared/state';
import styles from './ExportDialog.module.css';

function fileDisplayName(filePath: string): string {
  const parts = filePath.split(/[/\\]/).filter(Boolean);
  return parts.at(-1) ?? filePath;
}

function splitWorkExportJobs(jobs: readonly JobRecord[]) {
  const exportsOnly = jobs.filter((job) => job.kind === 'export');
  const running = exportsOnly.filter((job) => job.state.status === 'running');
  const queued = exportsOnly.filter((job) => job.state.status === 'queued');
  const finished = exportsOnly
    .filter((job) => job.state.status !== 'running' && job.state.status !== 'queued')
    .reverse();
  return { active: [...running, ...queued], finished };
}

const FINISHED_STATUS = {
  completed: { label: '已完成', tone: 'success' as const },
  failed: { label: '导出失败', tone: 'danger' as const },
  cancelled: { label: '已取消', tone: 'default' as const },
};

/** 将预检问题转为 C 端可读说明，避免以 `[16:9 · F0]` 开头的排版提醒被通用异常清洗器吞掉。 */
function formatPreflightIssue(issue: ExportPreflight['issues'][number]): string {
  if (issue.category === 'outdated_template') {
    return issue.message.split('（')[0] ?? issue.message;
  }
  if (issue.category === 'custom_scene') {
    return '有画面暂时无法显示，请让导演检查后重新导出';
  }
  if (issue.category === 'layout') {
    const cleaned = issue.message
      .replace(/^\[(16:9|9:16)(?:\s*·\s*F\d+)?\]\s*/, (_, ratio: string) => `${ratio} 画面：`)
      .trim();
    return userError(cleaned, '部分画面存在排版重叠或溢出，可先回预览检查。');
  }
  return userError(issue.message, '请检查相关素材或设置后重试。');
}

/** 导出前检查状态与提醒列表（含落后模板非阻塞提醒与阻塞错误汇总）。 */
export function ExportPreflightSummary({
  preflight,
  checking,
  checkError,
  fallbackIssues = [],
}: {
  preflight?: ExportPreflight | undefined;
  checking: boolean;
  checkError: string;
  fallbackIssues?: ExportPreflight['issues'];
}) {
  const issues = preflight?.issues ?? (checking ? [] : fallbackIssues);
  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.length - errorCount;
  return (
    <section className={styles.preflight} aria-label="导出前检查">
      <div className={styles.preflightHead}>
        <span>导出前检查</span>
        {checking ? (
          <Badge>检查中…</Badge>
        ) : checkError ? (
          <Badge tone="danger">检查失败</Badge>
        ) : errorCount > 0 ? (
          <Badge tone="danger">{errorCount} 项需要先处理</Badge>
        ) : warningCount > 0 ? (
          <Badge tone="warning">{warningCount} 项提醒（仍可导出）</Badge>
        ) : (
          <Badge tone="success">全部通过</Badge>
        )}
      </div>
      {checkError && <p className={styles.statusError}>{checkError}</p>}
      {issues.length > 0 && (
        <ul className={styles.issueList}>
          {issues.map((issue, idx) => (
            <li
              key={idx}
              data-severity={issue.severity}
              data-category={issue.category}
              data-disclosure={issue.fileNames ? '' : undefined}
            >
              {issue.fileNames ? (
                <Disclosure title={issue.message}>
                  {issue.fileNames.map((name, index) => (
                    <div key={index}>{name}</div>
                  ))}
                </Disclosure>
              ) : (
                formatPreflightIssue(issue)
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** 导出 MP4 弹窗：优先展示当前作品正在进行和最近完成的导出任务，并支持配置新导出与双画幅入队。 */
export function ExportDialog({
  view,
  jobs = [],
  defaultNormalizeLoudness = true,
  send,
  done,
  close,
}: {
  view: WorkView;
  jobs?: readonly JobRecord[];
  defaultNormalizeLoudness?: boolean;
  send: Send;
  done?: () => void;
  close: () => void;
}) {
  const sceneBridge = useContext(SceneBridgeContext);
  const { active: activeExports, finished: finishedExports } = useMemo(
    () => splitWorkExportJobs(jobs),
    [jobs],
  );
  const hasActiveExport = activeExports.length > 0;
  const [showNewForm, setShowNewForm] = useState(false);
  const [dualAspect, setDualAspect] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [preflight, setPreflight] = useState<ExportPreflight | undefined>();
  const [checking, setChecking] = useState(Boolean(sceneBridge));
  const [checkError, setCheckError] = useState('');

  const formVisible = !hasActiveExport || showNewForm;

  const targetRatios = useMemo<AspectRatio[]>(
    () => (dualAspect ? ['16:9', '9:16'] : [view.work.aspectRatio]),
    [dualAspect, view.work.aspectRatio],
  );

  // 无桥接（如静态渲染单测）时基于当前快照做最小未确认授权提醒。
  const fallbackIssues = useMemo<ExportPreflight['issues']>(
    () =>
      sceneBridge
        ? []
        : assetLicenseWarnings(view.work.assets).map((warning) => ({
            severity: 'warning',
            category: 'unconfirmed_license',
            ...warning,
          })),
    [sceneBridge, view.work.assets],
  );

  useEffect(() => {
    if (!formVisible) return;
    const request = sceneBridge?.preflightExport(targetRatios);
    if (!request) return;
    let active = true;
    setChecking(true);
    setCheckError('');
    void request
      .then((result) => {
        if (active) setPreflight(result);
      })
      .catch((error) => {
        if (active) setCheckError(userError(error));
      })
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, [sceneBridge, targetRatios, formVisible]);

  const durationTicks = view.timeline.clips.reduce(
    (end, clip) => Math.max(end, clip.range.endTick),
    0,
  );
  const fps = [
    view.work.fps,
    ...FPS_PRESETS.filter(
      (f) => f.numerator !== view.work.fps.numerator || f.denominator !== view.work.fps.denominator,
    ),
  ];
  const v = viewport(view.work.aspectRatio);
  const blocked = Boolean(preflight && !preflight.ok) || Boolean(checkError);
  const recentCompleted = finishedExports.slice(0, 3);

  return (
    <Dialog title="导出 MP4" size="medium" close={close}>
      <div className={styles.workStrip} aria-label="当前作品信息">
        <div className={styles.workStripMain}>
          <span className={styles.workStripLabel}>当前作品</span>
          <strong className={styles.workStripTitle} title={view.work.metadata.title}>
            {view.work.metadata.title}
          </strong>
        </div>
        <div className={styles.workStripMeta}>
          <Badge>{view.work.aspectRatio}</Badge>
          <Badge>{timecode(durationTicks).split('.')[0]}</Badge>
        </div>
      </div>

      {hasActiveExport && (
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
            onClick={() => setShowNewForm((prev) => !prev)}
          >
            <Icon icon={showNewForm ? ArrowUp01Icon : PlusSignIcon} size={13} />
            {showNewForm ? '收起新导出配置' : '新建额外导出任务'}
          </Button>
        </section>
      )}

      {formVisible && (
        <form
          aria-label="导出设置"
          className={styles.form}
          onSubmit={async (e) => {
            e.preventDefault();
            if (submitting || blocked) return;
            const data = new FormData(e.currentTarget),
              scale = Number(data.get('scale'));
            const rate = fps[Number(data.get('fps'))] ?? view.work.fps,
              outputPath = String(data.get('output') ?? '').trim();
            const normalizeLoudness = data.has('normalizeLoudness');
            setSubmitting(true);
            try {
              let ok = true;
              for (const ratio of targetRatios) {
                const target = viewport(ratio);
                const accepted = await send({
                  type: 'start_export',
                  preset: {
                    aspectRatio: target.aspectRatio,
                    widthPx: target.widthPx * scale,
                    heightPx: target.heightPx * scale,
                    fps: rate,
                    format: 'mp4',
                    normalizeLoudness,
                    ...(normalizeLoudness && { targetLufs: -16 }),
                  },
                  ...(!dualAspect && outputPath ? { outputPath } : {}),
                });
                if (!accepted) {
                  ok = false;
                  break;
                }
              }
              if (ok) {
                setShowNewForm(false);
                done?.();
              }
            } finally {
              setSubmitting(false);
            }
          }}
        >
          <ExportPreflightSummary
            preflight={preflight}
            checking={checking}
            checkError={checkError}
            fallbackIssues={fallbackIssues}
          />

          <div className={styles.paramGrid}>
            <FieldLabel>
              分辨率
              <Select
                aria-label="分辨率"
                name="scale"
                defaultValue="1"
                options={[1, 2].map((k) => ({
                  value: String(k),
                  label: dualAspect
                    ? k === 1
                      ? '1080p（横竖双版）'
                      : '4K（横竖双版）'
                    : v.widthPx * k + ' × ' + v.heightPx * k,
                }))}
              />
            </FieldLabel>
            <FieldLabel>
              帧率
              <Select
                aria-label="帧率"
                name="fps"
                defaultValue="0"
                options={fps.map((f, i) => ({
                  value: String(i),
                  label: f.numerator + (f.denominator !== 1 ? '/' + f.denominator : '') + ' fps',
                }))}
              />
            </FieldLabel>
          </div>

          <div className={styles.optionsCard}>
            <div className={styles.optionRow}>
              <div className={styles.optionCopy}>
                <Checkbox
                  name="normalizeLoudness"
                  value="yes"
                  defaultChecked={defaultNormalizeLoudness}
                  onChange={(enabled) => void send({ type: 'set_export_loudness', enabled })}
                  label="音量统一到适合发布的响度（推荐）"
                />
                <span className={styles.checkboxHint}>
                  让人声和音乐的整体音量接近各平台的常见水平
                </span>
              </div>
            </div>
            <div className={styles.optionRow}>
              <div className={styles.optionCopy}>
                <span className={styles.optionTitle}>同时加入 16:9 横屏与 9:16 竖屏导出队列</span>
                <span className={styles.optionHint}>一次渲染输出横竖屏双版本，适合多平台发布</span>
              </div>
              <Switch
                aria-label="同时导出横竖双版"
                checked={dualAspect}
                onChange={(checked) => setDualAspect(checked)}
              />
            </div>
          </div>

          {!dualAspect && (
            <FieldLabel>
              输出路径（可选）
              <TextField name="output" placeholder="留空将自动保存到当前作品的导出文件夹" />
            </FieldLabel>
          )}

          <div className={styles.actions}>
            <Button
              type="button"
              size="sm"
              variant="subtle"
              onClick={() => void send({ type: 'export_subtitles', format: 'srt' })}
            >
              导出字幕 (.srt)
            </Button>
            <Button type="button" onClick={close}>
              取消
            </Button>
            <Button type="submit" variant="primary" disabled={submitting || checking || blocked}>
              {dualAspect ? '加入双版队列' : finishedExports.length > 0 ? '再次导出' : '开始导出'}
            </Button>
          </div>
        </form>
      )}

      {recentCompleted.length > 0 && (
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
              return (
                <article key={job.id} className={styles.recentItem}>
                  <div className={styles.recentCopy}>
                    <div className={styles.jobTitleWrap}>
                      <strong title={job.title}>{job.title}</strong>
                      <Badge tone={status.tone}>{status.label}</Badge>
                    </div>
                    {job.state.status === 'completed' && job.state.outputPath && (
                      <span
                        className={styles.outputPath}
                        title={fileDisplayName(job.state.outputPath)}
                      >
                        {fileDisplayName(job.state.outputPath)}
                      </span>
                    )}
                    {job.state.status === 'failed' && (
                      <span className={styles.statusError} role="alert">
                        {userError(job.state.message, '导出失败，请重试。')}
                      </span>
                    )}
                  </div>
                  {job.state.status === 'completed' && job.state.outputPath && (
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
      )}

      {hasActiveExport && !formVisible && (
        <div className={styles.actions}>
          <Button type="button" variant="subtle" onClick={close}>
            后台继续导出
          </Button>
        </div>
      )}
    </Dialog>
  );
}
