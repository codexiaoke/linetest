import type { ToolWorkEntry } from './timeline-types';

const EXPORTS = new Map([
  ['export_work.video', '成片'],
  ['export_work.subtitles', '字幕'],
  ['export_work.cover', '封面'],
  ['export_work.publish_text', '发布文案'],
]);

export type StatBucket = 'scenes' | 'narrations' | 'previews' | 'exports';

/** 统计实际制作调用。只改稿、对齐、预检和挑选封面候选都不会生成对应文件。 */
export function classifyToolStat({
  toolKey,
  coverCandidates,
}: ToolWorkEntry): StatBucket | undefined {
  if (toolKey === 'write_scene' || toolKey === 'write_scene.template') return 'scenes';
  if (toolKey === 'speak_narration') return 'narrations';
  if (toolKey.startsWith('preview_canvas.')) return 'previews';
  if (EXPORTS.has(toolKey) && !coverCandidates) return 'exports';
  return undefined;
}

const GROUPS = {
  'inspect_work.skill': 'guide',
  inspect_work: 'outline',
  'inspect_work.clips': 'clips',
  'inspect_work.templates': 'templates',
  'inspect_work.source': 'source',
  'inspect_work.provenance': 'provenance',
  inspect_media: 'media',
  'inspect_media.frames': 'media',
  'inspect_media.doc': 'document',
  'inspect_media.notes': 'notes',
  'inspect_media.import.local': 'imports',
  'inspect_media.import.plugin': 'imports',
  'inspect_media.import.generate': 'imports',
  edit_timeline: 'timeline',
  'edit_timeline.audio': 'audio',
  'edit_timeline.style': 'style',
  'edit_timeline.withdraw': 'withdraw',
  'speak_narration.text': 'text',
  'speak_narration.align': 'align',
  'export_work.preflight': 'preflight',
  'export_work.cover': 'coverCandidates',
  update_plan: 'plan',
} as const;

type Group =
  StatBucket | (typeof GROUPS)[keyof typeof GROUPS] | 'search' | 'read' | 'other' | 'request';
type Totals = Partial<Record<Group, { first: number; count: number }>>;

function groupFor(entry: ToolWorkEntry): Group {
  const stat = classifyToolStat(entry);
  if (stat) return stat;
  const { toolKey, icon } = entry;
  if (Object.hasOwn(GROUPS, toolKey)) return GROUPS[toolKey as keyof typeof GROUPS];
  if (toolKey.startsWith('ask_user.')) return 'request';
  if (icon === 'search' || icon === 'read') return icon;
  if (icon === 'edit') return 'timeline';
  return 'other';
}

/** 分组摘要只汇总成功操作，保留首次出现顺序，重复修改同一幕只展示一次幕名。 */
export function collectToolMetrics(tools: readonly ToolWorkEntry[]) {
  const totals: Totals = {};
  const sceneTitles = new Set<string>();
  const exports = new Set<string>();
  let workTitle: string | undefined;
  let previewVideo = false;
  let previewCheck = false;
  tools.forEach((entry, index) => {
    if (entry.failed || entry.active) return;
    const key = groupFor(entry);
    const group = (totals[key] ??= { first: index, count: 0 });
    group.count += entry.clipCount ?? 1;
    if (key === 'scenes' && entry.targetName) sceneTitles.add(entry.targetName);
    if (key === 'style' && entry.targetName) workTitle = entry.targetName;
    if (key === 'exports') {
      const product = EXPORTS.get(entry.toolKey);
      if (product) exports.add(product);
    }
    if (key === 'previews') {
      if (entry.toolKey === 'preview_canvas.video') previewVideo = true;
      else previewCheck = true;
    }
  });
  return {
    totals,
    sceneTitles: [...sceneTitles],
    exports: [...exports],
    workTitle,
    previewVideo,
    previewCheck,
  };
}

export type ToolMetrics = ReturnType<typeof collectToolMetrics>;
