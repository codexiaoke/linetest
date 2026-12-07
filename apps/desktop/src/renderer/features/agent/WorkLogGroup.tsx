import { useEffect, useState } from 'react';
import {
  AiBrain01Icon,
  AlertCircleIcon,
  ArrowDown01Icon,
  ArrowRight01Icon,
  CheckListIcon,
  CommandLineIcon,
  Edit02Icon,
  EyeIcon,
  Image01Icon,
  Search01Icon,
  SparklesIcon,
  Wrench01Icon,
} from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../shared/ui';
import { ChatMarkdown } from './ChatMarkdown';
import {
  formatClockTime,
  formatWorkDuration,
  type TimelineBlock,
  type ToolIconCategory,
  type WorkLogEntry,
} from './turn-timeline';
import s from './WorkLogGroup.module.css';

type AgentTurnBlock = Extract<TimelineBlock, { kind: 'agent_turn' }>;

function toolCategoryIcon(category: ToolIconCategory) {
  switch (category) {
    case 'read':
      return EyeIcon;
    case 'command':
      return CommandLineIcon;
    case 'edit':
      return Edit02Icon;
    case 'search':
      return Search01Icon;
    case 'frame':
      return Image01Icon;
    case 'propose':
      return SparklesIcon;
    case 'tool':
      return Wrench01Icon;
  }
}

function LiveElapsedText({ startedAt }: { startedAt: string | undefined }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const startMs = startedAt ? Date.parse(startedAt) : NaN;
  const elapsed = Number.isFinite(startMs) ? Math.max(0, now - startMs) : 0;
  return <>正在工作 · {formatWorkDuration(elapsed)}</>;
}

function WorkLogEntryRow({ entry }: { entry: WorkLogEntry }) {
  const [expanded, setExpanded] = useState(false);
  const timeText = formatClockTime(entry.createdAt);

  if (entry.kind === 'thought' || entry.kind === 'commentary') {
    return (
      <div className={s.entryWrap}>
        <Button
          variant="subtle"
          className={s.entryBtn}
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          <span className={s.entryIcon} aria-hidden="true">
            <Icon icon={AiBrain01Icon} size={14} />
          </span>
          <span className={s.entryLabel}>{entry.preview}</span>
          {timeText && <span className={s.entryTime}>{timeText}</span>}
          <span className={s.entryChevron} aria-hidden="true">
            <Icon icon={ArrowRight01Icon} size={12} />
          </span>
        </Button>
        {expanded && (
          <div className={s.details}>
            <ChatMarkdown text={entry.text} variant="muted" />
          </div>
        )}
      </div>
    );
  }

  if (entry.kind === 'plan') {
    const doneCount = entry.plan.entries.filter((e) => e.status === 'completed').length;
    return (
      <div className={s.entryWrap}>
        <Button
          variant="subtle"
          className={s.entryBtn}
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          <span className={s.entryIcon} aria-hidden="true">
            <Icon icon={CheckListIcon} size={14} />
          </span>
          <span className={s.entryLabel}>
            执行计划（{doneCount}/{entry.plan.entries.length}）
          </span>
          {timeText && <span className={s.entryTime}>{timeText}</span>}
          <span className={s.entryChevron} aria-hidden="true">
            <Icon icon={ArrowRight01Icon} size={12} />
          </span>
        </Button>
        {expanded && (
          <div className={s.details}>
            <ul className={s.planList}>
              {entry.plan.entries.map((step, idx) => (
                <li key={idx} className={s.planItem} data-status={step.status}>
                  <span className={s.planMark} aria-hidden="true">
                    {step.status === 'completed' ? '✓' : step.status === 'in_progress' ? '●' : '○'}
                  </span>
                  <span>{step.content}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  }

  const hasDetail = Boolean(
    entry.tool.inputText || entry.tool.outputText || entry.tool.locations?.length,
  );
  const icon = entry.failed ? AlertCircleIcon : toolCategoryIcon(entry.icon);

  return (
    <div className={s.entryWrap}>
      <Button
        variant="subtle"
        className={s.entryBtn}
        data-failed={entry.failed || undefined}
        data-active={entry.active || undefined}
        aria-expanded={hasDetail ? expanded : undefined}
        onClick={() => {
          if (hasDetail) setExpanded((v) => !v);
        }}
      >
        <span className={s.entryIcon} aria-hidden="true">
          <Icon icon={icon} size={14} />
        </span>
        <span className={s.entryLabel}>{entry.label}</span>
        {timeText && <span className={s.entryTime}>{timeText}</span>}
        {hasDetail && (
          <span className={s.entryChevron} aria-hidden="true">
            <Icon icon={ArrowRight01Icon} size={12} />
          </span>
        )}
      </Button>
      {expanded && hasDetail && (
        <div className={s.details}>
          {entry.tool.locations && entry.tool.locations.length > 0 && (
            <div className={s.toolSection}>
              <span className={s.toolSectionLabel}>涉及路径</span>
              <pre className={s.toolPre}>{entry.tool.locations.join('\n')}</pre>
            </div>
          )}
          {entry.tool.inputText && (
            <div className={s.toolSection}>
              <span className={s.toolSectionLabel}>输入参数</span>
              <pre className={s.toolPre}>{entry.tool.inputText}</pre>
            </div>
          )}
          {entry.tool.outputText && (
            <div className={s.toolSection}>
              <span className={s.toolSectionLabel}>返回结果</span>
              <pre className={s.toolPre}>{entry.tool.outputText}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * T3 Code 风格可折叠工作日志：
 * - 回合完成后默认折叠为“工作了 X 分 X 秒 v”，点击展开工具汇总行与逐条思考/工具活动行；
 * - 回合进行中实时显示跳秒与最新执行条目，不与最终回答混排。
 */
export function WorkLogGroup({ turn }: { turn: AgentTurnBlock }) {
  const [userExpanded, setUserExpanded] = useState<boolean | undefined>(undefined);
  if (turn.workEntries.length === 0) return null;

  const isRunning = turn.status === 'running';
  const expanded = userExpanded ?? isRunning;
  const durationText =
    turn.elapsedMs !== undefined ? formatWorkDuration(turn.elapsedMs) : undefined;
  const onlyThoughts = turn.workEntries.every((e) => e.kind === 'thought');
  const headerLabel =
    turn.status === 'interrupted'
      ? durationText
        ? `已停止 · 工作了 ${durationText}`
        : '已停止本轮生成'
      : durationText
        ? `工作了 ${durationText}`
        : onlyThoughts
          ? '思考过程'
          : `工作过程（${turn.workEntries.length} 步）`;
  const summaryTime = formatClockTime(turn.completedAt ?? turn.startedAt);

  return (
    <div className={s.group}>
      <Button
        variant="subtle"
        className={s.toggleRow}
        aria-expanded={expanded}
        onClick={() => setUserExpanded((prev) => !(prev ?? isRunning))}
      >
        {isRunning && <span className={s.liveDot} aria-hidden="true" />}
        <span>{isRunning ? <LiveElapsedText startedAt={turn.startedAt} /> : headerLabel}</span>
        <span className={s.toggleChevron} aria-hidden="true">
          <Icon icon={ArrowDown01Icon} size={13} />
        </span>
      </Button>

      {expanded && (
        <div className={s.list} role="region" aria-label="工作过程详情">
          {turn.summaryText && (
            <div className={s.summaryRow}>
              <span className={s.entryIcon} aria-hidden="true">
                <Icon icon={Wrench01Icon} size={14} />
              </span>
              <span className={s.entryLabel}>{turn.summaryText}</span>
              {summaryTime && <span className={s.entryTime}>{summaryTime}</span>}
            </div>
          )}
          {turn.workEntries.map((entry) => (
            <WorkLogEntryRow key={entry.id} entry={entry} />
          ))}
        </div>
      )}
    </div>
  );
}
