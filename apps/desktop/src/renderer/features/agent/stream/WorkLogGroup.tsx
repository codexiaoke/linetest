import { memo, useEffect, useState } from 'react';
import { AiBrain01Icon, ArrowRight01Icon } from '@hugeicons/core-free-icons';
import { Button, Icon } from '../../../shared/ui';
import { DirectorStageStrip } from './DirectorStageStrip';
import { formatClockTime, formatWorkDuration, type TimelineBlock } from './turn-timeline';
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

function resolveHeaderLabel(turn: AgentTurnBlock): string {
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
  const onlyThoughts = turn.workEntries.every((e) => e.kind === 'thought');
  return onlyThoughts ? '思考过程' : `工作过程（${turn.workEntries.length} 步）`;
}

/**
 * 参考 T3 Code `WorkLog` / `WorkDisclosure`：
 * - 回合完成后默认折叠为干净的单行“工作了 X 分 X 秒 >”，无卡片底色与 hover 灰块；
 * - 连续步骤默认聚合为一行摘要，展开后显示可读进度，失败原文单独折叠；
 * - 时间戳与可展开箭头仅在悬停或展开时柔和显现，保持 C 端阅读区清爽。
 */
export const WorkLogGroup = memo(function WorkLogGroup({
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
          {isRunning ? <LiveElapsedText startedAt={turn.startedAt} /> : resolveHeaderLabel(turn)}
        </span>
        <span className={s.toggleChevron} aria-hidden="true">
          <Icon icon={ArrowRight01Icon} size={13} />
        </span>
      </Button>

      <AnimatedCollapse open={expanded}>
        <div
          className={s.sections}
          role="region"
          aria-label="工作过程详情"
          onMouseUp={(event) => {
            // 用户正选取过程文字时，回合结束后保留展开状态，避免选区随内容一起消失。
            const selection = window.getSelection();
            if (
              isRunning &&
              selection &&
              !selection.isCollapsed &&
              event.currentTarget.contains(selection.anchorNode)
            )
              setUserExpanded(true);
          }}
        >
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
          {/* 工具运行时只隐藏、不移除这一行。工具来回切换时高度不变，锁底的对话才不会上下跳。 */}
          {isRunning && (
            <div
              className={s.entryRow}
              data-active="true"
              data-reserved={hasActiveTool || undefined}
              role="status"
            >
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
});
