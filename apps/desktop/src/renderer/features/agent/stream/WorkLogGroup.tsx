import { memo, useEffect, useState, type ReactNode } from 'react';
import { AiBrain01Icon, ArrowRight01Icon } from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../../shared/ui';
import { DirectorStageStrip } from './DirectorStageStrip';
import {
  formatClockTime,
  formatWorkDuration,
  summarizeToolGroup,
  type TimelineBlock,
  type WorkLogSection,
} from './turn-timeline';
import { AnimatedCollapse, NonToolEntryRow, ToolBatchSection } from './WorkLogRows';
import s from './WorkLogGroup.module.css';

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

type AgentTurnBlock = Extract<TimelineBlock, { kind: 'agent_turn' }>;

function resolveHeaderLabel(turn: AgentTurnBlock, hasSubagents: boolean): string {
  const { elapsedMs } = turn;
  const durationText =
    elapsedMs === undefined
      ? undefined
      : elapsedMs < 1000
        ? '不到 1 秒'
        : ' ' + formatWorkDuration(elapsedMs);
  if (turn.status === 'interrupted') {
    return durationText ? `已停止 · 工作了${durationText}` : '已停止本轮生成';
  }
  if (durationText) return `工作了${durationText}`;
  if (turn.workEntries.length === 0 && hasSubagents) return '子智能体协作';
  const onlyThoughts = turn.workEntries.every((e) => e.kind === 'thought');
  return onlyThoughts ? '思考过程' : `工作过程（${turn.workEntries.length} 步）`;
}

/** 对齐 T3 Code `withoutSubagentDelegationRows`：同回合已有子智能体行时隐藏冗余的成功 `delegate_task` 工具行。 */
function filterDelegationSections(
  sections: readonly WorkLogSection[],
  hasSubagents: boolean,
): readonly WorkLogSection[] {
  if (!hasSubagents) return sections;
  const filtered: WorkLogSection[] = [];
  for (const section of sections) {
    if (section.kind !== 'tool_group') {
      filtered.push(section);
      continue;
    }
    const entries = section.entries.filter((e) => e.failed || e.toolKey !== 'delegate_task');
    if (entries.length === section.entries.length) {
      filtered.push(section);
    } else if (entries.length > 0) {
      filtered.push({
        ...section,
        entries,
        summary: summarizeToolGroup(entries),
        hasFailure: entries.some((e) => e.failed),
        active: entries.some((e) => e.active),
      });
    }
  }
  return filtered;
}

function renderWorkSection(
  section: WorkLogSection,
  onOpenLink?: (url: string) => void,
  onToggleDisclosure?: () => void,
) {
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
}

function WorkLogSectionsPanel(props: {
  readonly sections: readonly WorkLogSection[];
  readonly subagents?: ReactNode;
  readonly isRunning: boolean;
  readonly hasActiveTool: boolean;
  readonly onOpenLink?: ((url: string) => void) | undefined;
  readonly onToggleDisclosure?: (() => void) | undefined;
  readonly onKeepExpanded: () => void;
}) {
  return (
    <div
      className={s.sections}
      role="region"
      aria-label="工作过程详情"
      onMouseUp={(event) => {
        // 用户正选取过程文字时，回合结束后保留展开状态，避免选区随内容一起消失。
        const selection = window.getSelection();
        if (
          props.isRunning &&
          selection &&
          !selection.isCollapsed &&
          event.currentTarget.contains(selection.anchorNode)
        ) {
          props.onKeepExpanded();
        }
      }}
    >
      {props.sections.map((section) =>
        renderWorkSection(section, props.onOpenLink, props.onToggleDisclosure),
      )}
      {props.subagents}
      {/* 工具运行时只隐藏、不移除这一行。工具来回切换时高度不变，锁底的对话才不会上下跳。 */}
      {props.isRunning && (
        <div
          className={s.entryRow}
          data-active="true"
          data-reserved={props.hasActiveTool || undefined}
          role="status"
        >
          <span className={s.entryIcon} aria-hidden="true">
            <Icon icon={AiBrain01Icon} size={14} />
          </span>
          <span className={s.entryLabel}>正在构思下一步…</span>
        </div>
      )}
    </div>
  );
}

/**
 * 参考 T3 Code `WorkLog` / `WorkDisclosure`：
 * - 回合进行中自动展开，展示工具步骤与委派的子智能体行（位于最终正文上方）；
 * - 回合完成后默认折叠为干净的单行“工作了 X 分 X 秒 >”，已完成的子智能体同步收进折叠区；
 * - 仍有异步子智能体运行或失败时，折叠头提示运行数并将对应子智能体行保留在折叠头下方、正文上方。
 */
export const WorkLogGroup = memo(function WorkLogGroup({
  turn,
  showDirectorStages = false,
  hasSubagents = false,
  runningSubagentCount = 0,
  pinnedSubagents,
  subagents,
  onOpenLink,
  onToggleDisclosure,
}: {
  turn: AgentTurnBlock;
  showDirectorStages?: boolean;
  hasSubagents?: boolean;
  runningSubagentCount?: number;
  pinnedSubagents?: ReactNode;
  subagents?: ReactNode;
  onOpenLink?: ((url: string) => void) | undefined;
  onToggleDisclosure?: (() => void) | undefined;
}) {
  const [userExpanded, setUserExpanded] = useState<boolean | undefined>(undefined);
  const sections = filterDelegationSections(turn.workSections, hasSubagents);
  if (sections.length === 0 && !hasSubagents) return null;

  const isRunning = turn.status === 'running';
  const hasActiveTool = turn.workEntries.some(
    (entry) => entry.kind === 'tool_call' && entry.active,
  );
  const expanded = userExpanded ?? isRunning;
  const activeAgentSuffix =
    !expanded && runningSubagentCount > 0 ? ` · ${runningSubagentCount} 个子智能体运行中` : '';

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
          {isRunning ? (
            <LiveElapsedText startedAt={turn.startedAt} />
          ) : (
            resolveHeaderLabel(turn, hasSubagents)
          )}
          {activeAgentSuffix}
        </span>
        <span className={s.toggleChevron} aria-hidden="true">
          <Icon icon={ArrowRight01Icon} size={13} />
        </span>
      </Button>

      {!expanded && pinnedSubagents}

      <AnimatedCollapse open={expanded}>
        <WorkLogSectionsPanel
          sections={sections}
          subagents={subagents}
          isRunning={isRunning}
          hasActiveTool={hasActiveTool}
          onOpenLink={onOpenLink}
          onToggleDisclosure={onToggleDisclosure}
          onKeepExpanded={() => setUserExpanded(true)}
        />
      </AnimatedCollapse>
    </div>
  );
});
