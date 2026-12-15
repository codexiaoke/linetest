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
import { userError } from '../../../shared/model';
import { Button, Icon } from '../../../shared/ui';
import { ChatMarkdown } from './ChatMarkdown';
import {
  formatClockTime,
  type ToolIconCategory,
  type ToolWorkEntry,
  type WorkLogEntry,
  type WorkLogSection,
} from './turn-timeline';
import s from './WorkLogGroup.module.css';

const CATEGORY_ICONS = {
  read: EyeIcon,
  command: CommandLineIcon,
  edit: Edit02Icon,
  search: Search01Icon,
  frame: Image01Icon,
  propose: SparklesIcon,
  tool: Wrench01Icon,
} as const satisfies Record<ToolIconCategory, typeof EyeIcon>;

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
    return msg?.trim() ? userError(msg.trim(), '这一步执行未成功，请重试。') : undefined;
  } catch {
    const firstLine = raw.split(/\r?\n/).find((line) => line.trim().length > 0);
    if (!firstLine || firstLine.startsWith('{') || firstLine.startsWith('[')) return undefined;
    const cleaned = userError(firstLine.trim(), '这一步执行未成功，请重试。');
    return cleaned.length > 140 ? `${cleaned.slice(0, 140)}…` : cleaned;
  }
}

export function AnimatedCollapse({ open, children }: { open: boolean; children: ReactNode }) {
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

/** 参考 T3 Code `WorkLogRow`：单行极简静默展示，无灰色 hover 块、无「技术详情」和原始 JSON。 */
export function ToolCallRow({
  entry,
  timeText,
}: {
  entry: ToolWorkEntry;
  timeText: string | undefined;
}) {
  const icon = entry.failed ? AlertCircleIcon : CATEGORY_ICONS[entry.icon];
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

export function NonToolEntryRow({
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

  const toggle = () => {
    onToggleDisclosure?.();
    setExpanded((v) => !v);
  };

  if (entry.kind === 'thought') {
    return (
      <div className={s.entryWrap}>
        <Button variant="ghost" className={s.entryBtn} aria-expanded={expanded} onClick={toggle}>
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
      <Button variant="ghost" className={s.entryBtn} aria-expanded={expanded} onClick={toggle}>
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

export function ToolBatchSection({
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
            icon={section.hasFailure ? AlertCircleIcon : CATEGORY_ICONS[section.icon]}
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
