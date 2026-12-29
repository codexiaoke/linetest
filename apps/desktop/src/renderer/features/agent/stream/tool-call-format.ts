import { ProposedCommandSchema, TICKS_PER_SECOND, formatShortCardId } from '@linetest/contracts';
import { describeCommand } from '../review/describe-command';
import {
  assetName,
  clipTarget,
  displayName,
  reviewTime,
  type ReviewView,
} from '../review/review-labels';
import type { ToolCallView, ToolIconCategory, ToolWorkEntry } from './timeline-types';
import {
  GENERIC_TOOL_KINDS,
  STATIC_TOOL_LABELS,
  directorOperation,
  normalizeToolName,
  tryParseJson,
  unwrapDisplayInput,
  unwrapDisplayOutput,
  unwrapToolArgs,
} from './tool-call-labels';

interface ToolLabel extends Pick<ToolWorkEntry, 'targetName' | 'clipCount' | 'coverCandidates'> {
  readonly icon: ToolIconCategory;
  readonly action: string;
  readonly done?: string;
  readonly suffix?: string;
}

interface DynamicContext {
  readonly name: string;
  readonly args: Record<string, unknown>;
  readonly view: ReviewView;
  readonly displayOutput: string | undefined;
}

function formatPreview({ name, args, view }: DynamicContext): ToolLabel {
  if (Array.isArray(args.batch))
    return { icon: 'frame', action: `抽检 ${args.batch.length} 组画面` };
  if (Array.isArray(args.atSec) && name === 'preview_canvas.frames') {
    return { icon: 'frame', action: `抽检 ${args.atSec.length} 帧画布画面` };
  }
  const video = name === 'preview_canvas.video';
  const range = args.rangeSec;
  let scope = '';
  if (typeof args.clipId === 'string') {
    const clip = clipTarget(args.clipId, view);
    scope = video ? clip.name : clip.timed;
  } else if (Array.isArray(range) && range.length === 2 && range.every(Number.isFinite)) {
    scope = ` ${reviewTime(range[0] * TICKS_PER_SECOND)}–${reviewTime(range[1] * TICKS_PER_SECOND)} `;
  }
  if (video) return { icon: 'frame', action: `渲染${scope}预览小样` };
  return { icon: 'frame', action: scope ? `预览${scope.trimEnd()} 的分镜` : '预览全片分镜' };
}

function formatInspectMedia({ name, args, view }: DynamicContext): ToolLabel {
  const asset = assetName(args.assetId, view);
  if (name === 'inspect_media.notes') return { icon: 'propose', action: `记录${asset}的视觉场记` };
  if (name === 'inspect_media.frames') return { icon: 'read', action: `查看${asset}的原片画面` };
  return { icon: 'read', action: (args.retryAnalysis === true ? '分析' : '查看') + asset };
}

function formatInspectClips({ args, view }: DynamicContext): ToolLabel {
  const ids = Array.isArray(args.clipIds) ? args.clipIds : [args.clipId];
  const clipCount = ids.length;
  const target =
    clipCount > 1
      ? ` ${clipCount} 个片段`
      : typeof ids[0] === 'string'
        ? clipTarget(ids[0], view).timed
        : '片段详情';
  return { icon: 'read', action: '查看' + target, clipCount };
}

function formatTimelineEdit({ args, view }: DynamicContext): ToolLabel {
  const { commands, ops } = args;
  const icon = 'propose';
  if (Array.isArray(commands) && commands.length === 1) {
    const parsed = ProposedCommandSchema.safeParse(commands[0]);
    if (parsed.success) {
      const { text } = describeCommand(parsed.data, view);
      return { icon, action: '调整', suffix: ' · ' + text };
    }
  }
  if (!Array.isArray(ops) || !ops.length) return { icon, action: '调整时间轴' };
  if (ops.length > 1) return { icon, action: `编排时间轴（${ops.length} 项操作）` };
  const op = ops[0];
  if (op?.op === 'place_media') return { icon, action: '放入' + assetName(op.assetId, view) };
  if (typeof op?.clipId === 'string') {
    const target = clipTarget(op.clipId, view).timed;
    if (op.op === 'update_clip') return { icon, action: '调整' + target };
    if (op.op === 'split_clip') return { icon, action: '拆分' + target };
    if (op.op === 'remove_clip') return { icon, action: '移除' + target };
  }
  return { icon, action: '调整时间轴' };
}

/** 自动接受的修改卡不在对话里展示，改名须在活动行写明新标题，用户才知道发生过。 */
function formatStyleEdit({ args }: DynamicContext): ToolLabel {
  const ops: Record<string, unknown>[] = Array.isArray(args.ops) ? args.ops : [];
  const icon = 'propose';
  const titled = ops.findLast((op) => typeof op.title === 'string' && op.title.trim());
  if (typeof titled?.title !== 'string') return { icon, action: '调整成片风格与调色' };
  const targetName = titled.title.trim();
  const titleOnly = ops.every((op) =>
    Object.keys(op).every((key) => ['op', 'title', 'titleByUser'].includes(key)),
  );
  return {
    icon,
    action: `把标题改为「${targetName}」` + (titleOnly ? '' : '并调整成片风格'),
    targetName,
  };
}

function formatScene({ name, args, view }: DynamicContext): ToolLabel {
  const id = typeof args.clipId === 'string' ? args.clipId : undefined;
  const title = typeof args.title === 'string' ? displayName(args.title, id) : '';
  const clip = id ? clipTarget(id, view).clip : undefined;
  const clipTitle = displayName(clip?.title, id);
  const editing = Array.isArray(args.edits);
  const target = editing ? clipTitle || title : title || clipTitle;
  const targetName = target && !/\w+_\w+/.test(target) ? target : undefined;
  const action =
    name === 'write_scene.template' ? '套用画面模板' : editing ? '修改画面' : '编写画面';
  return {
    icon: 'propose',
    action: targetName ? `${action}「${targetName}」` : action,
    targetName,
  };
}

function formatSynthesize({ args, view }: DynamicContext): ToolLabel {
  const icon = 'propose';
  if (Array.isArray(args.items) && args.items.length) {
    return { icon, action: `合成 ${args.items.length} 句旁白配音` };
  }
  const ids = Array.isArray(args.clipIds) ? args.clipIds : [];
  if (ids.length === 1 && typeof ids[0] === 'string') {
    const { name, time } = clipTarget(ids[0], view);
    return { icon, action: `为${name}合成配音`, suffix: time ? ' · ' + time : '' };
  }
  return { icon, action: ids.length ? `为 ${ids.length} 段旁白合成配音` : '合成旁白配音' };
}

function formatWithdrawCard({ args, displayOutput }: DynamicContext): ToolLabel {
  const id =
    typeof args.withdrawCardId === 'string' ? args.withdrawCardId.trim().replace(/^#/, '') : '';
  const suffix = id ? ' ' + formatShortCardId(id) : '';
  const status = tryParseJson(displayOutput)?.status;
  return {
    icon: 'propose',
    action: '撤回修改卡' + suffix,
    done: (status === 'pending' ? '提交撤销申请' : '撤回修改卡') + suffix,
  };
}

const DYNAMIC_FORMATTERS: Record<string, (ctx: DynamicContext) => ToolLabel> = {
  inspect_work: ({ args }) => ({
    icon: 'read',
    action: args.includeAssets === false ? '查看作品大纲' : '读取作品与素材概况',
  }),
  'inspect_work.clips': formatInspectClips,
  inspect_media: formatInspectMedia,
  'inspect_media.frames': formatInspectMedia,
  'inspect_media.notes': formatInspectMedia,
  write_scene: formatScene,
  'write_scene.template': formatScene,
  edit_timeline: formatTimelineEdit,
  'edit_timeline.style': formatStyleEdit,
  'edit_timeline.withdraw': formatWithdrawCard,
  speak_narration: formatSynthesize,
  'preview_canvas.frames': formatPreview,
  'preview_canvas.storyboard': formatPreview,
  'preview_canvas.video': formatPreview,
  'export_work.video': ({ args }) =>
    args.layer === 'overlay'
      ? { icon: 'tool', action: '提交透明包装 MOV 导出任务' }
      : { icon: 'tool', action: '提交 MP4 导出任务', done: '提交 MP4 导出任务' },
  'export_work.subtitles': ({ args }) => ({
    icon: 'tool',
    action: `导出 ${args.format === 'vtt' ? 'VTT' : 'SRT'} 字幕`,
  }),
  'export_work.cover': ({ args }) =>
    typeof args.atSec === 'number'
      ? { icon: 'tool', action: '导出封面' }
      : { icon: 'read', action: '挑选封面画面', coverCandidates: true },
  delegate_task: ({ args }) => {
    const title = typeof args.title === 'string' ? args.title.trim() : '';
    const target = typeof args.target === 'string' ? args.target.split('/').at(-1)?.trim() : '';
    const detail = title || target;
    return {
      icon: 'tool',
      action: detail ? `委派「${detail}」` : '委派子智能体',
    };
  },
};

function statusLabel(status: ToolCallView['status'], label: ToolLabel): string {
  if (status === 'failed') return label.action + '失败';
  if (status === 'completed') return '已' + (label.done ?? label.action);
  return '正在' + label.action;
}

function resolveLabel(
  ctx: DynamicContext,
  toolKind?: string,
): { toolKey: string; spec: ToolLabel } {
  const { name } = ctx;
  const formatter = Object.hasOwn(DYNAMIC_FORMATTERS, name) ? DYNAMIC_FORMATTERS[name] : undefined;
  const entry = STATIC_TOOL_LABELS.get(name) ?? formatter?.(ctx);
  if (entry) return { toolKey: name, spec: entry };
  const kind = toolKind?.toLowerCase() ?? '';
  const generic = Object.hasOwn(GENERIC_TOOL_KINDS, kind) ? GENERIC_TOOL_KINDS[kind] : undefined;
  return {
    toolKey: generic?.icon ?? (name || 'tool'),
    spec: generic ?? { icon: 'tool', action: '处理任务' },
  };
}

// undefined 也是有效结果。缓存只持有原文，避免折叠行长期保留解析后的大对象。
function lazyText(read: () => string | undefined) {
  let cached: string | undefined | null = null;
  return () => {
    if (cached === null) cached = read();
    return cached;
  };
}

/** 将 ACP 和内置导演的调用统一转为中文活动行。外部工具的标题、命令和路径不进入摘要。 */
export function formatToolCallDisplay(item: ToolCallView, view?: ReviewView) {
  const { wrappedToolName, args } = unwrapToolArgs(tryParseJson(item.inputText));
  const toolName =
    normalizeToolName(wrappedToolName) ||
    normalizeToolName(item.name) ||
    normalizeToolName(item.title);
  const name = directorOperation(toolName, args);
  const readInput = lazyText(() =>
    unwrapDisplayInput(item.inputText, unwrapToolArgs(tryParseJson(item.inputText)).args),
  );
  const readOutput = lazyText(() => unwrapDisplayOutput(item.outputText));
  const { toolKey, spec } = resolveLabel(
    {
      name,
      args: args ?? {},
      view,
      get displayOutput() {
        return readOutput();
      },
    },
    item.toolKind,
  );
  return {
    toolKey,
    label: statusLabel(item.status, spec) + (spec.suffix ?? ''),
    icon: spec.icon,
    ...(spec.targetName ? { targetName: spec.targetName } : {}),
    ...(spec.clipCount ? { clipCount: spec.clipCount } : {}),
    ...(spec.coverCandidates ? { coverCandidates: true } : {}),
    get displayInput() {
      return readInput();
    },
    get displayOutput() {
      return readOutput();
    },
  };
}
