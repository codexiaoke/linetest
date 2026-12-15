import type { WorkbenchSnapshot } from '@linetest/contracts';
import {
  formatComputeHeadline,
  formatHardwareTier,
  formatPreflightCheck,
  type Send,
} from '../../../shared/model';
import { Badge, Button } from '../../../shared/ui';
import g from '../GeneralSettings.module.css';
import s from '../SettingsPage.module.css';

const tones = {
  pending: 'default',
  running: 'accent',
  ready: 'success',
  attention: 'warning',
  unavailable: 'danger',
  optional: 'default',
} as const;

/** 卡片只展示最近一轮快照，重跑后由应用入口根据宿主的轮次打开结果。 */
export function PreflightSummaryCard({
  preflight,
  send,
}: {
  preflight: WorkbenchSnapshot['preflight'];
  send: Send;
}) {
  const { compute, checks, status } = preflight;
  const running = status === 'running';
  const tier = compute && formatHardwareTier(compute.recommendedTier);
  return (
    <section className={s.card} aria-label="片场环境体检">
      <div className={s.summaryRow}>
        <div className={g.titleCluster}>
          <h3 className={g.cardTitle}>片场环境体检</h3>
          {tier && (
            <span title={tier.description}>
              <Badge tone="accent">{tier.label}</Badge>
            </span>
          )}
        </div>
        <Button
          variant="subtle"
          disabled={running}
          onClick={() => void send({ type: 'run_environment_preflight' })}
        >
          {running ? '正在体检…' : '重新运行环境体检'}
        </Button>
      </div>
      <p className={s.cardDesc}>
        {compute
          ? formatComputeHeadline(compute)
          : {
              idle: '尚未运行环境体检',
              running: '正在读取本机信息…',
              completed: '未能读取本机信息',
            }[status]}
      </p>
      <div className={g.tags}>
        {checks.map((item) => {
          const check = formatPreflightCheck(item);
          return (
            <Badge key={item.id} tone={tones[check.status]}>
              {check.title} · {check.label}
            </Badge>
          );
        })}
      </div>
    </section>
  );
}
