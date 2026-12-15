import type { TimelineBlock, ToolWorkEntry } from './turn-timeline';
import s from './DirectorStageStrip.module.css';

const STAGES = [
  {
    label: '准备',
    tools: [
      'read_skill',
      'get_work_outline',
      'get_work_outline.assets',
      'inspect_asset',
      'inspect_asset.frames',
      'search_assets',
      'inspect_clip',
      'inspect_clip.provenance',
      'inspect_clip.source',
      'search_media_library',
      'search_stock_media',
    ],
  },
  {
    label: '剪辑',
    tools: [
      'propose_auto_edit.storyboard_draft',
      'propose_timeline_edit',
      'propose_narration.text',
      'propose_auto_edit.silent_pacing',
      'propose_auto_edit.trim_capture_idles',
      'propose_auto_edit.vlog_montage',
      'propose_auto_edit.talking_head_cut',
    ],
  },
  {
    label: '画面',
    tools: [
      'propose_scene.primitive',
      'propose_custom_scene',
      'propose_scene.template',
      'propose_scene.refresh_templates',
      'add_media.local',
      'add_media.plugin',
      'add_media.generate',
      'propose_timeline_edit.effect',
      'propose_auto_edit.portrait_reflow',
    ],
  },
  { label: '配音', tools: ['propose_narration.synthesize', 'propose_narration.align'] },
  { label: '调音', tools: ['propose_auto_edit.audio_package'] },
  {
    label: '检查',
    tools: [
      'preview.frames',
      'preview.storyboard',
      'preview.video',
      'export.preflight',
      'export.video',
      'export.subtitles',
      'export.cover',
    ],
  },
];

const SCENE_STAT_KEYS = new Set([
  'propose_custom_scene',
  'propose_scene.primitive',
  'propose_scene.template',
]);
const NARRATION_STAT_KEYS = new Set(['propose_narration.synthesize', 'propose_narration.align']);
const EXPORT_STAT_KEYS = new Set(['export.video', 'export.cover', 'export.subtitles']);

type StatBucket = 'scenes' | 'narrations' | 'previews' | 'exports';

function classifyToolStat(key: string): StatBucket | undefined {
  if (SCENE_STAT_KEYS.has(key)) return 'scenes';
  if (NARRATION_STAT_KEYS.has(key)) return 'narrations';
  if (key.startsWith('preview.')) return 'previews';
  if (EXPORT_STAT_KEYS.has(key)) return 'exports';
  return undefined;
}

/** 从本轮真实工具调用汇总轻量制作统计（仅统计实际发生的配音、画面、审片与导出次数）。 */
export function deriveTurnResourceStats(turn: AgentTurn): string[] {
  const counts: Record<StatBucket, number> = { scenes: 0, narrations: 0, previews: 0, exports: 0 };
  const seen = new Set<string>();
  for (const entry of turn.workEntries) {
    if (entry.kind !== 'tool_call' || seen.has(entry.tool.toolCallId)) continue;
    seen.add(entry.tool.toolCallId);
    const bucket = classifyToolStat(entry.toolKey);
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
