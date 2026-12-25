import { useEffect, useState } from 'react';
import { AlertCircleIcon, Loading03Icon, StopIcon, Tick02Icon } from '@hugeicons/core-free-icons';
import { Icon } from '../../../shared/ui';
import { ProviderGlyph } from '../settings/ProviderGlyph';
import { formatWorkDuration } from '../stream/turn-timeline';
import {
  SUBAGENT_STATUS_LABELS,
  subagentGlyphId,
  threadPreview,
  type Thread,
  type Turn,
} from './threads';
import s from './Assistant.module.css';

/** 对齐 T3 Code AgentElapsed：运行中按秒跳动，结束后固定显示真实耗时。 */
export function SubagentElapsed({ turn }: { turn: Turn }) {
  const [now, setNow] = useState(Date.now);
  const live = turn.status === 'running';
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live]);
  const end = live ? now : turn.finishedAt;
  if (!turn.startedAt || !end) return <>{SUBAGENT_STATUS_LABELS[turn.status]}</>;
  const ms = Math.max(0, end - turn.startedAt);
  return <>{ms < 1000 ? '不到 1 秒' : formatWorkDuration(ms)}</>;
}

/** 对齐 T3 Code SubagentAvatar：品牌矢量徽标 + 右下角状态色点。 */
export function SubagentAvatar({
  turn,
  framed = false,
  showDot = true,
}: {
  turn: Turn;
  framed?: boolean;
  showDot?: boolean;
}) {
  return (
    <span
      className={s.avatar}
      data-framed={framed || undefined}
      data-status={turn.status}
      aria-hidden="true"
    >
      <ProviderGlyph id={subagentGlyphId(turn)} size={framed ? 13 : 15} />
      {showDot && <span className={s.statusDot} data-status={turn.status} />}
    </span>
  );
}

export function SubagentStatusIcon({ status }: { status: Turn['status'] }) {
  if (status === 'running') {
    return (
      <span className={s.spin} aria-hidden="true">
        <Icon icon={Loading03Icon} size={13} />
      </span>
    );
  }
  if (status === 'completed') {
    return (
      <span className={s.ok} aria-hidden="true">
        <Icon icon={Tick02Icon} size={13} />
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className={s.err} aria-hidden="true">
        <Icon icon={AlertCircleIcon} size={13} />
      </span>
    );
  }
  return (
    <span className={s.mutedIcon} aria-hidden="true">
      <Icon icon={StopIcon} size={12} />
    </span>
  );
}

/** 对齐 T3 Code SubagentTooltipContent：悬停展示标题、完整模型、状态耗时与最新预览。 */
export function SubagentHoverCard({ thread }: { thread: Thread }) {
  const { latest, title } = thread;
  const preview = threadPreview(latest);
  return (
    <div className={s.hoverCard} role="tooltip">
      <div className={s.hoverTitle}>{title}</div>
      <div className={s.hoverRow}>
        <ProviderGlyph id={subagentGlyphId(latest)} size={12} />
        <span className={s.hoverMeta}>{latest.label}</span>
      </div>
      <div className={s.hoverRow}>
        <span className={s.hoverStatus} data-status={latest.status}>
          <SubagentStatusIcon status={latest.status} />
          {SUBAGENT_STATUS_LABELS[latest.status]}
        </span>
        <span className={s.hoverElapsed}>
          <SubagentElapsed turn={latest} />
        </span>
      </div>
      {preview && <div className={s.hoverPreview}>{preview}</div>}
    </div>
  );
}
