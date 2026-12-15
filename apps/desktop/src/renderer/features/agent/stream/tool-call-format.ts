import { ProposedCommandSchema, TICKS_PER_SECOND } from '@linetest/contracts';
import { describeCommand } from '../review/describe-command';
import { assetName, clipTarget, reviewTime, type ReviewView } from '../review/review-labels';
import type { ToolCallView, ToolIconCategory } from './timeline-types';
import {
  GENERIC_TOOL_KINDS,
  STATIC_TOOL_LABELS,
  directorOperation,
  normalizeToolName,
  tryParseJson,
  unwrapDisplayInput,
  unwrapDisplayOutput,
  unwrapToolArgs,
  type ToolArgs,
} from './tool-call-labels';

type VerbFn = (ing: string, done: string, err: string) => string;

interface ToolDisplayCore {
  readonly label: string;
  readonly targetName?: string | undefined;
  readonly icon: ToolIconCategory;
  readonly toolKey: string;
}

interface DynamicContext {
  readonly name: string;
  readonly args: ToolArgs;
  readonly view: ReviewView;
  readonly verb: VerbFn;
  readonly displayOutput: string | undefined;
}

function formatRangeSec(args: ToolArgs): string | undefined {
  if (typeof args?.startSec !== 'number' || typeof args?.endSec !== 'number') return undefined;
  return `${reviewTime(args.startSec * TICKS_PER_SECOND)}–${reviewTime(args.endSec * TICKS_PER_SECOND)}`;
}

function formatPreviewFrames({ args, verb }: DynamicContext): ToolDisplayCore {
  const frames = Array.isArray(args?.frameIndices)
    ? args.frameIndices.length
    : Array.isArray(args?.frames)
      ? args.frames.length
      : 0;
  const target = frames > 0 ? ` ${frames} 帧画面` : '画面帧';
  return {
    label: verb(`正在抽取${target}`, `已抽取${target}`, `抽取${target}失败`),
    icon: 'frame',
    toolKey: 'preview.frames',
  };
}

function formatPreviewStoryboard({ args, view, verb }: DynamicContext): ToolDisplayCore {
  const range = formatRangeSec(args);
  const target =
    typeof args?.clipId === 'string'
      ? clipTarget(args.clipId, view).timed
      : range
        ? `${range} 的画面`
        : args?.startSec !== undefined || args?.endSec !== undefined
          ? '指定时段的画面'
          : '全片分镜';
  return {
    label: verb(`正在预览${target}`, `已预览${target}`, `预览${target}失败`),
    icon: 'frame',
    toolKey: 'preview.storyboard',
  };
}

function formatPreviewVideo({ args, view, verb }: DynamicContext): ToolDisplayCore {
  const range = formatRangeSec(args);
  const scope =
    typeof args?.clipId === 'string'
      ? clipTarget(args.clipId, view).name + ' '
      : range
        ? ` ${range} `
        : '';
  return {
    label: verb(`正在预览${scope}动态效果`, `已预览${scope}动态效果`, `预览${scope}动态效果失败`),
    icon: 'frame',
    toolKey: 'preview.video',
  };
}

function formatInspectAsset({ name, args, view, verb }: DynamicContext): ToolDisplayCore {
  const asset = assetName(args?.assetId, view);
  const target = name === 'inspect_asset.frames' ? asset + '的画面' : asset;
  return {
    label: verb(`正在看${target}`, `已查看${target}`, `查看${target}失败`),
    icon: 'read',
    toolKey: name,
  };
}

function formatInspectClip({ args, view, verb }: DynamicContext): ToolDisplayCore {
  const batchIds = Array.isArray(args?.clipIds)
    ? args.clipIds.filter((id): id is string => typeof id === 'string')
    : [];
  const firstId = batchIds[0] ?? (typeof args?.clipId === 'string' ? args.clipId : undefined);
  const target =
    batchIds.length > 1
      ? ` ${batchIds.length} 个片段`
      : firstId
        ? clipTarget(firstId, view).timed
        : '片段详情';
  return {
    label: verb(`正在查看${target}`, `已查看${target}`, `查看${target}失败`),
    icon: 'read',
    toolKey: 'inspect_clip',
  };
}

function formatTimelineEdit({ name, args, view, verb }: DynamicContext): ToolDisplayCore {
  if (Array.isArray(args?.commands) && args.commands.length === 1) {
    const parsed = ProposedCommandSchema.safeParse(args.commands[0]);
    if (parsed.success) {
      const { text } = describeCommand(parsed.data, view);
      return {
        label: verb(`正在调整 · ${text}`, `已调整 · ${text}`, `调整失败 · ${text}`),
        icon: 'propose',
        toolKey: name,
      };
    }
  }
  return name === 'propose_timeline_edit.effect'
    ? {
        label: verb('正在添加转场与效果', '已添加转场与效果', '添加转场与效果失败'),
        icon: 'propose',
        toolKey: name,
      }
    : {
        label: verb('正在调整时间轴', '已调整时间轴', '调整时间轴失败'),
        icon: 'propose',
        toolKey: name,
      };
}

function formatCustomScene({ args, view, verb }: DynamicContext): ToolDisplayCore {
  const rawTarget =
    typeof args?.clipTitle === 'string' && args.clipTitle.trim()
      ? args.clipTitle.trim()
      : typeof args?.clipId === 'string'
        ? clipTarget(args.clipId, view).name.replace(/^「|」$/g, '')
        : typeof args?.label === 'string' && args.label.trim()
          ? args.label.trim()
          : undefined;
  const cleanTarget =
    rawTarget && !/^片段\b/.test(rawTarget) && !/\w+_\w+/.test(rawTarget) ? rawTarget : undefined;
  const sceneTitle = cleanTarget ? `「${cleanTarget}」` : '';
  return {
    label: verb(
      `正在制作画面${sceneTitle}`,
      `已制作画面${sceneTitle}`,
      `制作画面${sceneTitle}失败`,
    ),
    ...(cleanTarget ? { targetName: cleanTarget } : {}),
    icon: 'propose',
    toolKey: 'propose_custom_scene',
  };
}

function formatSynthesize({ args, view, verb }: DynamicContext): ToolDisplayCore {
  const ids = Array.isArray(args?.clipIds) ? args.clipIds : [];
  let target = '旁白';
  let time = '';
  if (ids.length === 1 && typeof ids[0] === 'string') {
    const clip = clipTarget(ids[0], view);
    target = clip.name;
    if (clip.time) time = ' · ' + clip.time;
  } else if (ids.length > 1) {
    target = ` ${ids.length} 段旁白`;
  }
  return {
    label: verb(`正在为${target}配音`, `已为${target}配音`, `为${target}配音失败`) + time,
    icon: 'propose',
    toolKey: 'propose_narration.synthesize',
  };
}

function formatWithdrawCard({ args, displayOutput, verb }: DynamicContext): ToolDisplayCore {
  const rawId = typeof args?.cardId === 'string' ? args.cardId.trim().replace(/^#/, '') : '';
  const target = rawId ? ` #${rawId.slice(0, 8)}` : '';
  const done =
    tryParseJson(displayOutput)?.status === 'pending'
      ? `已提交撤销申请${target}`
      : `已撤回修改卡${target}`;
  return {
    label: verb(`正在处理修改卡${target}`, done, `处理修改卡${target}失败`),
    icon: 'propose',
    toolKey: 'withdraw_change_card',
  };
}

function formatExportSubtitles({ args, verb }: DynamicContext): ToolDisplayCore {
  const fmt = args?.format === 'vtt' ? 'VTT' : 'SRT';
  return {
    label: verb(`正在导出 ${fmt} 字幕`, `已导出 ${fmt} 字幕`, `导出 ${fmt} 字幕失败`),
    icon: 'tool',
    toolKey: 'export.subtitles',
  };
}

const DYNAMIC_FORMATTERS: Record<string, (ctx: DynamicContext) => ToolDisplayCore> = {
  inspect_asset: formatInspectAsset,
  'inspect_asset.frames': formatInspectAsset,
  inspect_clip: formatInspectClip,
  'preview.frames': formatPreviewFrames,
  'preview.storyboard': formatPreviewStoryboard,
  'preview.video': formatPreviewVideo,
  propose_timeline_edit: formatTimelineEdit,
  'propose_timeline_edit.effect': formatTimelineEdit,
  propose_custom_scene: formatCustomScene,
  'propose_narration.synthesize': formatSynthesize,
  withdraw_change_card: formatWithdrawCard,
  'export.subtitles': formatExportSubtitles,
};

/** 将 ACP 工具调用格式化为可读中文活动行、归类键与语义图标类别。 */
export function formatToolCallDisplay(item: ToolCallView, view?: ReviewView) {
  const running = item.status === 'pending' || item.status === 'in_progress';
  const failed = item.status === 'failed';
  const verb: VerbFn = (ing, done, err) => (failed ? err : running ? ing : done);
  const { wrappedToolName, args } = unwrapToolArgs(tryParseJson(item.inputText));
  const toolName =
    normalizeToolName(wrappedToolName) ||
    normalizeToolName(item.name) ||
    normalizeToolName(item.title);
  const name = directorOperation(toolName, args);
  const displayInput = unwrapDisplayInput(item.inputText, args);
  const displayOutput = unwrapDisplayOutput(item.outputText);

  const staticEntry = STATIC_TOOL_LABELS.get(name);
  if (staticEntry) {
    return {
      label: verb(staticEntry.ing, staticEntry.done, staticEntry.err),
      icon: staticEntry.icon,
      toolKey: name,
      displayInput,
      displayOutput,
    };
  }
  const formatter = DYNAMIC_FORMATTERS[name];
  if (formatter) {
    return { ...formatter({ name, args, view, verb, displayOutput }), displayInput, displayOutput };
  }

  // 外部智能体的标题、命令和路径可能含作品内部标识，仅在技术详情中展示。
  const generic = GENERIC_TOOL_KINDS[item.toolKind?.toLowerCase() ?? ''] ?? {
    icon: 'tool' as const,
    action: '处理任务',
  };
  return {
    label: verb(`正在${generic.action}`, `已${generic.action}`, `${generic.action}失败`),
    icon: generic.icon,
    toolKey: generic.icon === 'tool' && name ? name : generic.icon,
    displayInput,
    displayOutput,
  };
}
