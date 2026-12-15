import type { WorkbenchSnapshot } from '@linetest/contracts';
import {
  formatComputeHeadline,
  formatHardwareTier,
  formatPermissionStatus,
  formatPreflightCheck,
} from '../../shared/model';
import { Badge } from '../../shared/ui';
import s from './PreflightCheckList.module.css';

type Preflight = WorkbenchSnapshot['preflight'];

/** 复查仅读取授权快照，进入体检不会触发任何系统权限弹窗。 */
function Permissions({ permissions }: { permissions: NonNullable<Preflight['permissions']> }) {
  return (
    <div className={s.permissions}>
      <span>麦克风 · {formatPermissionStatus(permissions.microphone)}</span>
      <span>屏幕录制 · {formatPermissionStatus(permissions.screenRecording)}</span>
      <span>仅读取现状，用时再申请</span>
    </div>
  );
}

function summary(preflight: Preflight, item: Preflight['checks'][number], connected: boolean) {
  if (item.id === 'compute' && preflight.compute) return formatComputeHeadline(preflight.compute);
  if (connected) return '已有可用的导演通道';
  const check = formatPreflightCheck(item);
  if (check.status === 'optional') return '可按需配置，支持后续下载离线模型或接入云端';
  return item.summary || check.label;
}

/** 沿用契约的固定轨道顺序；配置时保留其余三项的状态，导演一项跟随实时通道。 */
export function PreflightCheckList({
  preflight,
  manual,
  compact = false,
  directorReady,
}: {
  preflight: Preflight;
  manual: boolean;
  compact?: boolean;
  directorReady: boolean;
}) {
  return (
    <div className={s.results}>
      <ul className={s.list} data-compact={compact} aria-label="体检项目">
        {preflight.checks.map((item) => {
          const director = item.id === 'director';
          const connected = director && directorReady && preflight.status === 'completed';
          const check = formatPreflightCheck(connected ? { ...item, status: 'ready' } : item);
          const tier =
            item.id === 'compute' &&
            preflight.compute &&
            formatHardwareTier(preflight.compute.recommendedTier);
          const connect = director && compact && !directorReady;
          const title = connect ? '接通 AI 导演' : check.title;
          return (
            <li key={item.id} className={s.track} data-status={check.status} data-connect={connect}>
              <span className={s.dot} aria-label={check.label} role="img" />
              <div className={s.copy}>
                <div className={s.name}>
                  <strong>{compact ? title : item.title}</strong>
                  {!compact && tier && (
                    <span title={tier.description}>
                      <Badge tone="accent">{tier.label}</Badge>
                    </span>
                  )}
                </div>
                {!compact && <p>{summary(preflight, item, connected)}</p>}
              </div>
              {!compact && (
                <span className={s.elapsed}>
                  {item.elapsedMs === undefined ? '—' : item.elapsedMs + ' ms'}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {manual && preflight.permissions && <Permissions permissions={preflight.permissions} />}
    </div>
  );
}
