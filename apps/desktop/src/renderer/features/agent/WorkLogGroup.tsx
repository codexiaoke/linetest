import { useEffect, useState, type ReactNode } from 'react';
import {
  AiBrain01Icon,
  AlertCircleIcon,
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
import { userError } from '../../shared/model';
import { ChatMarkdown } from './ChatMarkdown';
import { DirectorStageStrip } from './DirectorStageStrip';
import {
  formatClockTime,
  formatWorkDuration,
  type TimelineBlock,
  type ToolIconCategory,
  type ToolWorkEntry,
  type WorkLogEntry,
  type WorkLogSection,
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

function extractFailureReason(entry: ToolWorkEntry): string | undefined {
  if (!entry.failed) return undefined;
  const raw = (entry.displayOutput ?? entry.tool.outputText ?? '').trim();
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const msg =
      typeof parsed.error === 'string'
        ? parsed.error
        : typeof parsed.message === 'string'
          ? parsed.message
          : undefined;
    if (msg?.trim()) return userError(msg.trim(), '这一步执行未成功，请重试。');
    return undefined;
  } catch {
    const firstLine = raw.split(/\r?\n/).find((line) => line.trim().length > 0);
    if (!firstLine || firstLine.startsWith('{') || firstLine.startsWith('[')) return undefined;
    const cleaned = userError(firstLine.trim(), '这一步执行未成功，请重试。');
    return cleaned.length > 140 ? `${cleaned.slice(0, 140)}…` : cleaned;
  }
}

function AnimatedCollapse({ open, children }: { open: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  const [visible, setVisible] = useState(open);

  useEffect(() => {
    if (open) {
      setMounted(true);
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => setVisible(true));
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        window.cancelAnimationFrame(raf2);
      };
    }
    setVisible(false);
    const timer = window.setTimeout(() => setMounted(false), 200);
    return () => window.clearTimeout(timer);
  }, [open]);

  if (!mounted) return null;
  return (
    <div className={s.collapse} data-open={visible || undefined}>
      <div className={s.collapseInner}>{children}</div>
    </div>
  );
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

/** 参考 T3 Code `WorkLogRow`：单行极简静默展示，无灰色 hover 块、无「技术详情」和原始 JSON。 */
function ToolCallRow({ entry, timeText }: { entry: ToolWorkEntry; timeText: string | undefined }) {
  const icon = entry.failed ? AlertCircleIcon : toolCategoryIcon(entry.icon);
  const failureReason = extractFailureReason(entry);

  return (
    <div className={s.entryWrap}>
      <div
        className={s.entryRow}
        data-failed={entry.failed || undefined}
        data-active={entry.active || undefined}
        data-waiting={entry.awaitingPermission || undefined}
      >
        <span className={s.entryIcon} aria-hidden="true">
          <Icon icon={icon} size={14} />
        </span>
        <span className={s.entryLabel} title={entry.label}>
          {entry.label}
        </span>
        {timeText && (
          <span className={s.entryTrailing}>
            <span className={s.entryTime}>{timeText}</span>
          </span>
        )}
      </div>
      {failureReason && <p className={s.failureNote}>{failureReason}</p>}
    </div>
  );
}

function NonToolEntryRow({
  entry,
  timeText,
  onOpenLink,
  onToggleDisclosure,
}: {
  entry: Exclude<WorkLogEntry, ToolWorkEntry>;
  timeText: string | undefined;
  onOpenLink?: ((url: string) => void) | undefined;
  onToggleDisclosure?: (() => void) | undefined;
}) {
  const [expanded, setExpanded] = useState(false);

  if (entry.kind === 'commentary') {
    return (
      <div className={s.commentary}>
        <ChatMarkdown text={entry.text} variant="prose" onOpenLink={onOpenLink} />
      </div>
    );
  }

  if (entry.kind === 'thought') {
    return (
      <div className={s.entryWrap}>
        <Button
          variant="ghost"
          className={s.entryBtn}
          aria-expanded={expanded}
          onClick={() => {
            onToggleDisclosure?.();
            setExpanded((v) => !v);
          }}
        >
          <span className={s.entryIcon} aria-hidden="true">
            <Icon icon={AiBrain01Icon} size={14} />
          </span>
          <span className={s.entryLabel}>思考过程</span>
          <span className={s.entryTrailing}>
            {timeText && <span className={s.entryTime}>{timeText}</span>}
            <span className={s.entryChevron} aria-hidden="true">
              <Icon icon={ArrowRight01Icon} size={12} />
            </span>
          </span>
        </Button>
        <AnimatedCollapse open={expanded}>
          <div className={s.details}>
            <ChatMarkdown text={entry.text} variant="muted" onOpenLink={onOpenLink} />
          </div>
        </AnimatedCollapse>
      </div>
    );
  }

  const doneCount = entry.plan.entries.filter((e) => e.status === 'completed').length;
  return (
    <div className={s.entryWrap}>
      <Button
        variant="ghost"
        className={s.entryBtn}
        aria-expanded={expanded}
        onClick={() => {
          onToggleDisclosure?.();
          setExpanded((v) => !v);
        }}
      >
        <span className={s.entryIcon} aria-hidden="true">
          <Icon icon={CheckListIcon} size={14} />
        </span>
        <span className={s.entryLabel}>
          执行计划（{doneCount}/{entry.plan.entries.length}）
        </span>
        <span className={s.entryTrailing}>
          {timeText && <span className={s.entryTime}>{timeText}</span>}
          <span className={s.entryChevron} aria-hidden="true">
            <Icon icon={ArrowRight01Icon} size={12} />
          </span>
        </span>
      </Button>
      <AnimatedCollapse open={expanded}>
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
      </AnimatedCollapse>
    </div>
  );
}

function ToolBatchSection({
  section,
  headerTime,
  onToggleDisclosure,
}: {
  section: Extract<WorkLogSection, { kind: 'tool_group' }>;
  headerTime: string | undefined;
  onToggleDisclosure?: (() => void) | undefined;
}) {
  const [expanded, setExpanded] = useState(() => section.hasFailure);
  if (section.entries.length === 1 && section.entries[0]) {
    return <ToolCallRow entry={section.entries[0]} timeText={headerTime} />;
  }
  return (
    <div className={s.toolGroup}>
      <Button
        variant="ghost"
        className={s.entryBtn}
        data-group-head="true"
        data-failed={section.hasFailure || undefined}
        data-active={section.active || undefined}
        aria-expanded={expanded}
        onClick={() => {
          onToggleDisclosure?.();
          setExpanded((v) => !v);
        }}
      >
        <span className={s.entryIcon} aria-hidden="true">
          <Icon
            icon={section.hasFailure ? AlertCircleIcon : toolCategoryIcon(section.icon)}
            size={14}
          />
        </span>
        <span className={s.entryLabel} title={section.summary}>
          {section.summary}
        </span>
        <span className={s.entryTrailing}>
          {headerTime && <span className={s.entryTime}>{headerTime}</span>}
          <span className={s.entryChevron} aria-hidden="true">
            <Icon icon={ArrowRight01Icon} size={12} />
          </span>
        </span>
      </Button>
      <AnimatedCollapse open={expanded}>
        <div className={s.toolChildren}>
          {section.entries.map((entry) => (
            <ToolCallRow key={entry.id} entry={entry} timeText={formatClockTime(entry.createdAt)} />
          ))}
        </div>
      </AnimatedCollapse>
    </div>
  );
}

/**
 * 参考 T3 Code `WorkLog` / `WorkDisclosure`：
 * - 回合完成后默认折叠为干净的单行“工作了 X 分 X 秒 >”，无卡片底色与 hover 灰块；
 * - 连续步骤默认聚合为一行摘要，展开后用简洁对齐呈现人话进度，绝不暴露原始 JSON 与技术详情；
 * - 时间戳与可展开箭头仅在悬停或展开时柔和显现，保持 C 端阅读区清爽。
 */
export function WorkLogGroup({
  turn,
  showDirectorStages = false,
  onOpenLink,
  onToggleDisclosure,
}: {
  turn: AgentTurnBlock;
  showDirectorStages?: boolean;
  onOpenLink?: ((url: string) => void) | undefined;
  onToggleDisclosure?: (() => void) | undefined;
}) {
  const [userExpanded, setUserExpanded] = useState<boolean | undefined>(undefined);
  if (turn.workSections.length === 0) return null;

  const isRunning = turn.status === 'running';
  const hasActiveTool = turn.workEntries.some(
    (entry) => entry.kind === 'tool_call' && entry.active,
  );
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

  return (
    <div className={s.group}>
      {showDirectorStages && <DirectorStageStrip turn={turn} />}
      <Button
        variant="ghost"
        className={s.toggleRow}
        data-running={isRunning || undefined}
        aria-expanded={expanded}
        onClick={() => {
          onToggleDisclosure?.();
          setUserExpanded((prev) => !(prev ?? isRunning));
        }}
      >
        {isRunning && <span className={s.liveDot} aria-hidden="true" />}
        <span className={isRunning ? s.liveText : undefined}>
          {isRunning ? <LiveElapsedText startedAt={turn.startedAt} /> : headerLabel}
        </span>
        <span className={s.toggleChevron} aria-hidden="true">
          <Icon icon={ArrowRight01Icon} size={13} />
        </span>
      </Button>

      <AnimatedCollapse open={expanded}>
        <div className={s.sections} role="region" aria-label="工作过程详情">
          {turn.workSections.map((section) => {
            const rawTime = formatClockTime(
              section.kind === 'tool_group' ? section.createdAt : section.entry.createdAt,
            );
            if (section.kind === 'tool_group') {
              return (
                <ToolBatchSection
                  key={section.id}
                  section={section}
                  headerTime={rawTime}
                  onToggleDisclosure={onToggleDisclosure}
                />
              );
            }
            return (
              <NonToolEntryRow
                key={section.id}
                entry={section.entry}
                timeText={rawTime}
                onOpenLink={onOpenLink}
                onToggleDisclosure={onToggleDisclosure}
              />
            );
          })}
          {isRunning && !hasActiveTool && (
            <div className={s.entryRow} data-active="true" role="status">
              <span className={s.entryIcon} aria-hidden="true">
                <Icon icon={AiBrain01Icon} size={14} />
              </span>
              <span className={s.entryLabel}>正在构思下一步…</span>
            </div>
          )}
        </div>
      </AnimatedCollapse>
    </div>
  );
}
