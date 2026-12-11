import type { TimelineBlock, ToolWorkEntry } from './turn-timeline';
import s from './WorkLogGroup.module.css';

const STAGES = [
  {
    label: '摸底',
    tools: [
      'get_editing_guide',
      'list_director_packs',
      'get_work_outline',
      'list_assets',
      'inspect_asset',
      'inspect_source_frames',
      'search_assets',
      'inspect_clip',
      'query_provenance',
      'read_custom_scene_source',
      'search_media_library',
      'search_stock_media',
    ],
  },
  {
    label: '骨架',
    tools: [
      'propose_storyboard_draft',
      'propose_timeline_edit',
      'propose_narration',
      'propose_silent_pacing',
      'propose_trim_capture_idles',
      'propose_vlog_montage',
      'propose_talking_head_cut',
    ],
  },
  {
    label: '画面',
    tools: [
      'propose_primitive_scene',
      'propose_custom_scene',
      'propose_scene_template',
      'propose_refresh_scene_templates',
      'import_media_asset',
      'generate_image_asset',
      'propose_effect',
      'propose_portrait_reflow',
    ],
  },
  { label: '配音', tools: ['synthesize_narration', 'batch_synthesize_narration'] },
  { label: '混音', tools: ['propose_audio_package'] },
  {
    label: '自检',
    tools: ['inspect_frames', 'inspect_storyboard', 'render_preview_clip', 'preflight_export'],
  },
];

type StageStatus = 'unseen' | 'active' | 'completed' | 'failed' | 'interrupted';

const STATUS_LABELS: Record<StageStatus, string> = {
  unseen: '未调用',
  active: '进行中',
  completed: '已完成',
  failed: '有失败',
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
  const tools = new Map<string, ToolWorkEntry>();
  for (const entry of turn.workEntries) {
    if (entry.kind === 'tool_call') tools.set(entry.tool.toolCallId, entry);
  }

  const isRunning = turn.status === 'running';
  let matched = 0;
  const stages = STAGES.map(({ label, tools: toolKeys }) => {
    const calls = Array.from(tools.values()).filter((entry) => toolKeys.includes(entry.toolKey));
    matched += calls.length;
    return { label, status: stageStatus(calls, isRunning) };
  });
  return matched >= (isRunning ? 1 : 2) ? stages : [];
}

export function DirectorStageStrip({ turn }: { turn: AgentTurn }) {
  const stages = deriveDirectorStages(turn);
  if (!stages.length) return null;

  return (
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
  );
}
