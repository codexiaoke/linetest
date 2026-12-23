import { classifyToolStat, type StatBucket } from './tool-group-metrics';
import type { TimelineBlock, ToolWorkEntry } from './turn-timeline';
import s from './DirectorStageStrip.module.css';

const STAGES = [
  {
    label: '准备',
    tools: [
      'inspect_work',
      'inspect_work.skill',
      'inspect_work.templates',
      'inspect_work.source',
      'inspect_work.provenance',
      'inspect_work.clips',
      'inspect_media',
      'inspect_media.search',
      'inspect_media.frames',
      'inspect_media.notes',
      'inspect_media.doc',
      'inspect_media.import.local',
      'inspect_media.import.plugin',
      'inspect_media.import.generate',
      'ask_user.pick_files',
      'ask_user.transcribe_consent',
      'ask_user.record_voice',
      'ask_user.form',
      'ask_user.confirm',
      'search_media_library',
      'search_stock_media',
      'web_search',
      'web_fetch',
      'update_plan',
    ],
  },
  { label: '剪辑', tools: ['edit_timeline', 'edit_timeline.withdraw', 'speak_narration.text'] },
  { label: '画面', tools: ['write_scene', 'write_scene.template', 'edit_timeline.style'] },
  { label: '配音', tools: ['speak_narration', 'speak_narration.align'] },
  { label: '调音', tools: ['edit_timeline.audio'] },
  {
    label: '检查',
    tools: [
      'preview_canvas.frames',
      'preview_canvas.storyboard',
      'preview_canvas.video',
      'export_work.preflight',
      'export_work.video',
      'export_work.subtitles',
      'export_work.cover',
      'export_work.publish_text',
    ],
  },
];

/** 同一调用可能先到达工具名，再补入参和结果，阶段与计数均取最后一次更新。 */
function turnTools(turn: AgentTurn) {
  const calls = new Map<string, ToolWorkEntry>();
  for (const entry of turn.workEntries) {
    if (entry.kind === 'tool_call') calls.set(entry.tool.toolCallId, entry);
  }
  return Array.from(calls.values());
}

/** 从本轮真实工具调用汇总轻量制作统计（仅统计实际发生的配音、画面、审片与导出次数）。 */
export function deriveTurnResourceStats(turn: AgentTurn): string[] {
  const counts: Record<StatBucket, number> = { scenes: 0, narrations: 0, previews: 0, exports: 0 };
  for (const entry of turnTools(turn)) {
    const bucket = classifyToolStat(entry);
    if (bucket) counts[bucket] += 1;
  }
  const labels: readonly [StatBucket, string][] = [
    ['scenes', '画面'],
    ['narrations', '配音'],
    ['previews', '审片'],
    ['exports', '导出'],
  ];
  return labels.flatMap(([key, label]) => (counts[key] > 0 ? [`${label} ${counts[key]}`] : []));
}

type StageStatus = 'unseen' | 'active' | 'completed' | 'failed' | 'interrupted';

const STATUS_LABELS: Record<StageStatus, string> = {
  unseen: '未开始',
  active: '进行中',
  completed: '已完成',
  failed: '有步骤失败',
  interrupted: '未完成',
};

type AgentTurn = Extract<TimelineBlock, { kind: 'agent_turn' }>;

function stageStatus(tools: readonly ToolWorkEntry[], isRunning: boolean): StageStatus {
  if (tools.length === 0) return 'unseen';
  if (isRunning && tools.some((entry) => entry.active)) return 'active';
  if (tools.some((entry) => entry.failed)) return 'failed';
  if (tools.some((entry) => entry.active)) return 'interrupted';
  return 'completed';
}

/** 每个阶段只反映已记录的工具状态，后续阶段出现时不会补齐被跳过的步骤。 */
export function deriveDirectorStages(turn: AgentTurn) {
  const tools = turnTools(turn);
  const isRunning = turn.status === 'running';
  let matched = 0;
  const stages = STAGES.map(({ label, tools: toolKeys }) => {
    const calls = tools.filter((entry) => toolKeys.includes(entry.toolKey));
    matched += calls.length;
    return { label, status: stageStatus(calls, isRunning) };
  });
  return matched >= (isRunning ? 1 : 2) ? stages : [];
}

export function DirectorStageStrip({ turn }: { turn: AgentTurn }) {
  const stages = deriveDirectorStages(turn);
  if (!stages.length) return null;
  const stats = deriveTurnResourceStats(turn);

  return (
    <div className={s.directorStagesWrap}>
      <ol className={s.directorStages} aria-label="导演制作进度">
        {stages.map(({ label, status }, index) => (
          <li
            key={label}
            data-status={status}
            aria-label={`${index + 1} ${label} · ${STATUS_LABELS[status]}`}
            title={STATUS_LABELS[status]}
          >
            {index + 1} {label}
          </li>
        ))}
      </ol>
      {stats.length > 0 && (
        <span className={s.directorStats} aria-label="本轮制作统计">
          {stats.join(' · ')}
        </span>
      )}
    </div>
  );
}
