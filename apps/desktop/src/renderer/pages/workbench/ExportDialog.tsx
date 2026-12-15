import { useContext, useEffect, useMemo, useState } from 'react';
import {
  assetLicenseWarnings,
  type AspectRatio,
  type ExportPreflight,
  type JobRecord,
} from '@linetest/contracts';
import { Badge, Button, Dialog } from '../../shared/ui';
import { userError, type WorkView, type Send, timecode } from '../../shared/model';
import { SceneBridgeContext } from '../../shared/state';
import {
  ActiveExportSection,
  RecentExportsSection,
  splitWorkExportJobs,
} from './export/ExportJobLists';
import { ExportPreflightSummary } from './export/ExportPreflightSummary';
import { ExportSettingsForm } from './export/ExportSettingsForm';
import styles from './ExportDialog.module.css';

export { ExportPreflightSummary };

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
  const blocked = Boolean(preflight && !preflight.ok) || Boolean(checkError);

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
        <ActiveExportSection
          activeExports={activeExports}
          showNewForm={showNewForm}
          onToggleNewForm={() => setShowNewForm((prev) => !prev)}
          send={send}
        />
      )}

      {formVisible && (
        <ExportSettingsForm
          view={view}
          targetRatios={targetRatios}
          dualAspect={dualAspect}
          defaultNormalizeLoudness={defaultNormalizeLoudness}
          preflight={preflight}
          checking={checking}
          checkError={checkError}
          fallbackIssues={fallbackIssues}
          submitting={submitting}
          blocked={blocked}
          hasFinishedExports={finishedExports.length > 0}
          onDualAspectChange={setDualAspect}
          onSubmittingChange={setSubmitting}
          onSubmitted={() => {
            setShowNewForm(false);
            done?.();
          }}
          send={send}
          close={close}
        />
      )}

      <RecentExportsSection finishedExports={finishedExports} send={send} />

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
