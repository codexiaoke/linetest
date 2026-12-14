import { describeCommand } from './describe-command';
import { assetName, clipTarget, reviewTime, type ReviewView } from './review-labels';
import {
  ProposedCommandSchema,
  TICKS_PER_SECOND,
  type WorkbenchSnapshot,
} from '@linetest/contracts';

export type ChatMessageView = WorkbenchSnapshot['session']['messages'][number];
export type ChatItemViewData = ChatMessageView['items'][number];
export type ToolCallView = Extract<ChatItemViewData, { kind: 'tool_call' }>;
export type PlanView = Extract<ChatItemViewData, { kind: 'plan' }>;
export type InteractiveCardView = Exclude<
  ChatItemViewData,
  { kind: 'text' | 'thought' | 'tool_call' | 'plan' }
>;

export type ToolIconCategory =
  'read' | 'command' | 'edit' | 'search' | 'frame' | 'propose' | 'tool';

export type WorkLogEntry =
  | {
      readonly id: string;
      readonly kind: 'thought';
      readonly text: string;
      readonly preview: string;
      readonly createdAt?: string | undefined;
    }
  | {
      readonly id: string;
      readonly kind: 'commentary';
      readonly text: string;
      readonly preview: string;
      readonly createdAt?: string | undefined;
    }
  | {
      readonly id: string;
      readonly kind: 'tool_call';
      readonly tool: ToolCallView;
      readonly awaitingPermission?: boolean;
      readonly toolKey: string;
      readonly label: string;
      readonly icon: ToolIconCategory;
      readonly displayInput?: string | undefined;
      readonly displayOutput?: string | undefined;
      readonly failed: boolean;
      readonly active: boolean;
      readonly createdAt?: string | undefined;
    }
  | {
      readonly id: string;
      readonly kind: 'plan';
      readonly plan: PlanView;
      readonly createdAt?: string | undefined;
    };

export type ToolWorkEntry = Extract<WorkLogEntry, { kind: 'tool_call' }>;

/** 工作日志内按时间顺序切分的展示分组：思考/计划单列，连续工具调用聚为可折叠分组。 */
export type WorkLogSection =
  | {
      readonly id: string;
      readonly kind: 'entry';
      readonly entry: Exclude<WorkLogEntry, ToolWorkEntry>;
    }
  | {
      readonly id: string;
      readonly kind: 'tool_group';
      readonly summary: string;
      readonly entries: readonly ToolWorkEntry[];
      readonly createdAt?: string | undefined;
      readonly hasFailure: boolean;
      readonly active: boolean;
    };

export type TimelineBlock =
  | {
      readonly id: string;
      readonly kind: 'user';
      readonly references?: ChatMessageView['references'];
      readonly text: string;
      readonly createdAt?: string | undefined;
    }
  | {
      readonly id: string;
      readonly kind: 'system';
      readonly text: string;
      readonly createdAt?: string | undefined;
    }
  | {
      readonly id: string;
      readonly kind: 'agent_turn';
      readonly workEntries: readonly WorkLogEntry[];
      readonly workSections: readonly WorkLogSection[];
      readonly finalText: string;
      readonly cards: readonly InteractiveCardView[];
      readonly startedAt?: string | undefined;
      readonly completedAt?: string | undefined;
      readonly elapsedMs: number | undefined;
      readonly status: 'running' | 'completed' | 'interrupted' | 'failed';
      readonly summaryText: string | undefined;
      readonly hasFailure: boolean;
    };

/** 将毫秒耗时格式化为 T3 Code 风格的中文时长（如“28 秒”“1 分 29 秒”）。 */
export function formatWorkDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds} 秒`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分`;
}

/** 将 ISO 时间戳格式化为紧凑的本地 24 小时制 HH:MM。 */
export function formatClockTime(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return undefined;
  const date = new Date(ms);
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

/** 提取思考或过程发言的首行纯文本预览，剥离常见 Markdown 标记。 */
export function singleLinePreview(text: string, fallback = '思考过程'): string {
  const firstLine = text
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s*)/, '')
        .replace(/[*_`~]/g, '')
        .trim(),
    )
    .find((line) => line.length > 0);
  return firstLine || fallback;
}

function normalizeToolName(raw: string | undefined): string {
  if (!raw) return '';
  // 兼容 `linetest: inspect_clip`、`linetest__inspect_clip`、`linetest.inspect_clip`、`linetest/inspect_clip`。
  const cleaned = raw.trim().replace(/^[a-z0-9_-]+(?::\s*|__|\.|\/)/i, '');
  return cleaned.trim().toLowerCase();
}

function tryParseJson(raw: string | undefined): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** 解包 Codex ACP 对 MCP 工具参数的 `{ server, tool, arguments }` 外层信封。 */
function unwrapToolArgs(input: Record<string, unknown> | undefined): {
  wrappedToolName?: string;
  args: Record<string, unknown> | undefined;
} {
  if (!input) return { args: undefined };
  if (
    typeof input.tool === 'string' &&
    input.arguments &&
    typeof input.arguments === 'object' &&
    !Array.isArray(input.arguments)
  ) {
    return {
      wrappedToolName: input.tool,
      args: input.arguments as Record<string, unknown>,
    };
  }
  return { args: input };
}

/** 解包 Codex ACP 对 MCP 返回值的 `{ result: { content: [{ type: 'text', text }] } }` 外层信封。 */
function unwrapDisplayOutput(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const parsed = tryParseJson(raw);
  const resultObj =
    parsed?.result && typeof parsed.result === 'object' && !Array.isArray(parsed.result)
      ? (parsed.result as Record<string, unknown>)
      : parsed;
  const content = Array.isArray(resultObj?.content) ? resultObj.content : undefined;
  if (content) {
    const texts = content
      .filter(
        (item): item is { type: string; text: string } =>
          Boolean(item) &&
          typeof item === 'object' &&
          (item as { type?: unknown }).type === 'text' &&
          typeof (item as { text?: unknown }).text === 'string',
      )
      .map((item) => item.text.trim())
      .filter(Boolean);
    if (texts.length > 0) {
      const joined = texts.join('\n');
      const inner = tryParseJson(joined);
      return inner ? JSON.stringify(inner, null, 2) : joined;
    }
  }
  return raw;
}

function unwrapDisplayInput(
  raw: string | undefined,
  args: Record<string, unknown> | undefined,
): string | undefined {
  if (!raw) return undefined;
  if (args) {
    const serialized = JSON.stringify(args, null, 2);
    return serialized === '{}' ? undefined : serialized;
  }
  return raw;
}

/** 排除 Codex 自审：按完整标题或 Codex 为自审条目固定使用的 `guardian_assessment:` ID 前缀识别。 */
export function isInternalNoiseTool(item: ToolCallView): boolean {
  return item.title === 'Guardian Review' || item.toolCallId.startsWith('guardian_assessment:');
}

/** 只移除导演文本里独占一行的指令，保留正文、行内冒号及用户原话。 */
export function stripDirectorDirectives(text: string): string {
  return text.replace(/^[ \t]*::[\p{L}_][\p{L}\d_-]*\{.*\}[ \t]*(?:\r?\n|$)/gmu, '');
}

const DIRECTOR_TOOL_LABELS = new Map<
  string,
  { action: string; done?: string; icon: ToolIconCategory }
>([
  [
    'propose_auto_edit.talking_head_cut',
    { action: '生成口播精剪', done: '提交口播精剪提案', icon: 'propose' },
  ],
  [
    'propose_auto_edit.vlog_montage',
    { action: '生成 Vlog 踩点剪辑', done: '提交 Vlog 踩点剪辑', icon: 'propose' },
  ],
  ['propose_narration.align', { action: '对齐口播和字幕', icon: 'propose' }],
  ['request_from_user.pick_files', { action: '请你选素材', icon: 'tool' }],
  ['request_from_user.transcribe_consent', { action: '请你确认云端识别', icon: 'tool' }],
  ['request_from_user.record_voice', { action: '请你录口播', icon: 'tool' }],
  ['read_skill', { action: '查阅制作指南', icon: 'read' }],
  ['search_media_library', { action: '搜索本地素材', icon: 'search' }],
  ['search_assets', { action: '搜索素材台词', icon: 'search' }],
  ['inspect_clip.source', { action: '查看自定义画面', icon: 'read' }],
  [
    'propose_auto_edit.storyboard_draft',
    { action: '按风格套件生成全片分镜粗剪', done: '提交全片分镜粗剪提案', icon: 'propose' },
  ],
  [
    'propose_auto_edit.audio_package',
    { action: '生成底乐与微音效提案', done: '提交底乐与微音效提案', icon: 'propose' },
  ],
  [
    'propose_scene.template',
    { action: '生成高光画面模板提案', done: '提交高光画面模板提案', icon: 'propose' },
  ],
  ['add_media.plugin', { action: '引入素材并归档入库', done: '引入并归档素材', icon: 'propose' }],
  ['add_media.generate', { action: '生成图片并归档入库', done: '生成并归档图片', icon: 'propose' }],
  ['search_stock_media', { action: '检索在线素材库', done: '检索在线素材库', icon: 'search' }],
  [
    'propose_auto_edit.portrait_reflow',
    { action: '生成 9:16 竖屏重排提案', done: '提交 9:16 竖屏重排提案', icon: 'propose' },
  ],
  [
    'propose_auto_edit.silent_pacing',
    { action: '安排静音字幕的显示时间', done: '提交字幕时间调整', icon: 'propose' },
  ],
  [
    'propose_auto_edit.trim_capture_idles',
    { action: '生成录屏等待段裁剪提案', done: '提交录屏等待段裁剪提案', icon: 'propose' },
  ],
]);

/** 同一工具的不同操作对应不同制作阶段，从真实调用参数选择显示条目。 */
function directorOperation(name: string, args: Record<string, unknown> | undefined) {
  switch (name) {
    case 'preview':
    case 'propose_narration':
      return name + '.' + String(args?.mode ?? '');
    case 'request_from_user':
    case 'propose_auto_edit':
    case 'propose_scene':
    case 'export':
      return name + '.' + String(args?.kind ?? '');
    case 'add_media':
      return name + '.' + String(args?.source ?? '');
    case 'inspect_asset':
      return args?.frameAtSec ? 'inspect_asset.frames' : name;
    case 'get_work_outline':
      return args?.includeAssets ? 'get_work_outline.assets' : name;
    case 'inspect_clip':
      if (args?.path || args?.includeSource) return 'inspect_clip.source';
      if ((!args?.clipId && !args?.clipIds) || args.includeProvenance)
        return 'inspect_clip.provenance';
      return name;
    case 'propose_timeline_edit':
      return Array.isArray(args?.commands) &&
        args.commands.length &&
        args.commands.every((cmd) => cmd?.type === 'add_effect' || cmd?.type === 'add_transition')
        ? 'propose_timeline_edit.effect'
        : name;
    default:
      return name;
  }
}

/** 将 ACP 工具调用格式化为可读中文活动行、归类键与语义图标类别。 */
export function formatToolCallDisplay(
  item: ToolCallView,
  view?: ReviewView,
): {
  label: string;
  icon: ToolIconCategory;
  toolKey: string;
  displayInput?: string | undefined;
  displayOutput?: string | undefined;
} {
  const running = item.status === 'pending' || item.status === 'in_progress';
  const failed = item.status === 'failed';
  const verb = (ing: string, done: string, err: string) => (failed ? err : running ? ing : done);
  const rawInputObj = tryParseJson(item.inputText);
  const { wrappedToolName, args } = unwrapToolArgs(rawInputObj);
  const toolName =
    normalizeToolName(wrappedToolName) ||
    normalizeToolName(item.name) ||
    normalizeToolName(item.title);
  const name = directorOperation(toolName, args);
  const displayInput = unwrapDisplayInput(item.inputText, args);
  const displayOutput = unwrapDisplayOutput(item.outputText);

  const directorTool = DIRECTOR_TOOL_LABELS.get(name);
  if (directorTool) {
    const { action, done = action, icon } = directorTool;
    return {
      label: verb(`正在${action}`, `已${done}`, `${action}失败`),
      icon,
      toolKey: name,
      displayInput,
      displayOutput,
    };
  }

  if (name === 'inspect_asset' || name === 'inspect_asset.frames') {
    const asset = assetName(args?.assetId, view);
    const target = name === 'inspect_asset.frames' ? asset + '的画面' : asset;
    return {
      label: verb(`正在看${target}`, `已查看${target}`, `查看${target}失败`),
      icon: 'read',
      toolKey: name,
      displayInput,
      displayOutput,
    };
  }
  if (name === 'get_work_outline') {
    return {
      label: verb('正在查看作品大纲', '已查看作品大纲', '查看作品大纲失败'),
      icon: 'read',
      toolKey: 'get_work_outline',
      displayInput,
      displayOutput,
    };
  }
  if (name === 'get_work_outline.assets') {
    return {
      label: verb('正在读取作品素材与配音状态', '已读取作品素材与配音状态', '读取素材清单失败'),
      icon: 'read',
      toolKey: 'get_work_outline.assets',
      displayInput,
      displayOutput,
    };
  }
  if (name === 'inspect_clip') {
    const batchIds = Array.isArray(args?.clipIds)
      ? args.clipIds.filter((id): id is string => typeof id === 'string')
      : [];
    const target =
      batchIds.length > 1
        ? ` ${batchIds.length} 个片段`
        : batchIds.length === 1 && batchIds[0]
          ? clipTarget(batchIds[0], view).timed
          : typeof args?.clipId === 'string'
            ? clipTarget(args.clipId, view).timed
            : '片段详情';
    return {
      label: verb(`正在查看${target}`, `已查看${target}`, `查看${target}失败`),
      icon: 'read',
      toolKey: 'inspect_clip',
      displayInput,
      displayOutput,
    };
  }
  if (name === 'preview.frames') {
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
      displayInput,
      displayOutput,
    };
  }
  if (name === 'preview.storyboard') {
    let target = '全片分镜';
    if (typeof args?.clipId === 'string') target = clipTarget(args.clipId, view).timed;
    else if (typeof args?.startSec === 'number' && typeof args.endSec === 'number') {
      target = `${reviewTime(args.startSec * TICKS_PER_SECOND)}–${reviewTime(args.endSec * TICKS_PER_SECOND)} 的画面`;
    } else if (args?.startSec !== undefined || args?.endSec !== undefined)
      target = '指定时段的画面';
    return {
      label: verb(`正在预览${target}`, `已预览${target}`, `预览${target}失败`),
      icon: 'frame',
      toolKey: 'preview.storyboard',
      displayInput,
      displayOutput,
    };
  }
  if (name === 'preview.video') {
    let scope = '';
    if (typeof args?.clipId === 'string') scope = clipTarget(args.clipId, view).name + ' ';
    else if (typeof args?.startSec === 'number' && typeof args.endSec === 'number') {
      scope = ` ${reviewTime(args.startSec * TICKS_PER_SECOND)}–${reviewTime(args.endSec * TICKS_PER_SECOND)} `;
    }
    return {
      label: verb(
        `正在渲染${scope}临时动态预览片`,
        `已生成${scope}临时动态预览片`,
        `渲染${scope}临时动态预览片失败`,
      ),
      icon: 'frame',
      toolKey: 'preview.video',
      displayInput,
      displayOutput,
    };
  }
  if (name === 'inspect_clip.provenance') {
    return {
      label: verb('正在查看素材出处', '已查看素材出处', '查看素材出处失败'),
      icon: 'search',
      toolKey: 'inspect_clip.provenance',
      displayInput,
      displayOutput,
    };
  }
  if (
    (name === 'propose_timeline_edit' || name === 'propose_timeline_edit.effect') &&
    Array.isArray(args?.commands) &&
    args.commands.length === 1
  ) {
    const parsed = ProposedCommandSchema.safeParse(args.commands[0]);
    if (parsed.success) {
      const { text } = describeCommand(parsed.data, view);
      return {
        label: verb(`正在准备修改 · ${text}`, `已提交修改 · ${text}`, `提交修改失败 · ${text}`),
        icon: 'propose',
        toolKey: name,
        displayInput,
        displayOutput,
      };
    }
  }
  if (name === 'propose_timeline_edit') {
    return {
      label: verb('正在生成时间轴修改提案', '已提交时间轴修改提案', '时间轴修改提案失败'),
      icon: 'propose',
      toolKey: 'propose_timeline_edit',
      displayInput,
      displayOutput,
    };
  }
  if (name === 'propose_timeline_edit.effect') {
    return {
      label: verb('正在生成特效与转场提案', '已提交特效与转场提案', '特效与转场提案失败'),
      icon: 'propose',
      toolKey: 'propose_timeline_edit.effect',
      displayInput,
      displayOutput,
    };
  }
  if (name === 'propose_scene.primitive') {
    return {
      label: verb('正在生成原理画面提案', '已提交原理画面提案', '原理画面提案失败'),
      icon: 'propose',
      toolKey: 'propose_scene.primitive',
      displayInput,
      displayOutput,
    };
  }
  if (name === 'propose_custom_scene') {
    const sceneTitle =
      typeof args?.clipTitle === 'string' && args.clipTitle.trim()
        ? `「${args.clipTitle.trim()}」`
        : typeof args?.clipId === 'string'
          ? clipTarget(args.clipId, view).name
          : typeof args?.label === 'string' && args.label.trim()
            ? `「${args.label.trim()}」`
            : '';
    return {
      label: verb(
        `正在新建画面${sceneTitle}`,
        `已提交新画面${sceneTitle}`,
        `新建画面${sceneTitle}失败`,
      ),
      icon: 'propose',
      toolKey: 'propose_custom_scene',
      displayInput,
      displayOutput,
    };
  }
  if (name === 'propose_scene.refresh_templates') {
    return {
      label: verb('正在更新画面模板', '已提交画面模板更新', '更新画面模板失败'),
      icon: 'propose',
      toolKey: 'propose_scene.refresh_templates',
      displayInput,
      displayOutput,
    };
  }
  if (name === 'propose_narration.text') {
    return {
      label: verb('正在生成旁白提案', '已提交旁白提案', '旁白提案失败'),
      icon: 'propose',
      toolKey: 'propose_narration.text',
      displayInput,
      displayOutput,
    };
  }
  if (name === 'propose_narration.synthesize') {
    const ids = Array.isArray(args?.clipIds) ? args.clipIds : [];
    let target = '旁白';
    let time = '';
    if (ids.length === 1 && typeof ids[0] === 'string') {
      const clip = clipTarget(ids[0], view);
      target = clip.name;
      if (clip.time) time = ' · ' + clip.time;
    } else if (ids.length > 1) target = ` ${ids.length} 段旁白`;
    return {
      label: verb(`正在为${target}配音`, `已为${target}配音`, `为${target}配音失败`) + time,
      icon: 'propose',
      toolKey: 'propose_narration.synthesize',
      displayInput,
      displayOutput,
    };
  }
  if (name === 'withdraw_change_card') {
    const rawId = typeof args?.cardId === 'string' ? args.cardId.trim().replace(/^#/, '') : '';
    const target = rawId ? ` #${rawId.slice(0, 8)}` : '';
    const receipt = tryParseJson(displayOutput);
    const done =
      receipt?.status === 'pending' ? `已提交撤销申请${target}` : `已撤回修改卡${target}`;
    return {
      label: verb(`正在处理修改卡${target}`, done, `处理修改卡${target}失败`),
      icon: 'propose',
      toolKey: 'withdraw_change_card',
      displayInput,
      displayOutput,
    };
  }
  if (name === 'export.preflight') {
    return {
      label: verb('正在执行导出预检', '已完成导出预检', '导出预检失败'),
      icon: 'read',
      toolKey: 'export.preflight',
      displayInput,
      displayOutput,
    };
  }
  if (name === 'export.subtitles') {
    const fmt = args?.format === 'vtt' ? 'VTT' : 'SRT';
    return {
      label: verb(`正在导出 ${fmt} 字幕`, `已导出 ${fmt} 字幕`, `导出 ${fmt} 字幕失败`),
      icon: 'tool',
      toolKey: 'export.subtitles',
      displayInput,
      displayOutput,
    };
  }
  if (name === 'export.video') {
    return {
      label: verb('正在渲染并导出 MP4 成片', '已导出 MP4 成片', '导出 MP4 成片失败'),
      icon: 'tool',
      toolKey: 'export.video',
      displayInput,
      displayOutput,
    };
  }
  // 外部智能体的标题、命令和路径可能含作品内部标识，仅在技术详情中展示。
  const kind = item.toolKind?.toLowerCase();
  let icon: ToolIconCategory = 'tool';
  let action = '处理任务';
  if (kind === 'read') {
    icon = 'read';
    action = '读取文件';
  } else if (kind === 'execute') {
    icon = 'command';
    action = '执行操作';
  } else if (kind === 'edit' || kind === 'delete' || kind === 'move') {
    icon = 'edit';
    action = { edit: '修改文件', delete: '删除文件', move: '移动文件' }[kind];
  } else if (kind === 'search') {
    icon = 'search';
    action = '查找内容';
  }
  return {
    label: verb(`正在${action}`, `已${action}`, `${action}失败`),
    icon,
    toolKey: icon === 'tool' && name ? name : icon,
    displayInput,
    displayOutput,
  };
}

/** 将一组工具调用汇总成精准的自然中文概括（如“已查看作品大纲、已检查 6 个片段”）。 */
export function summarizeToolGroup(tools: readonly ToolWorkEntry[]): string {
  const failed = tools.filter((entry) => entry.failed).length;
  const active = tools.filter((entry) => entry.active).length;
  if (failed || active) {
    const completed = tools.length - failed - active;
    return [
      completed > 0 ? `已完成 ${completed} 项` : '',
      active > 0 ? `处理中 ${active} 项` : '',
      failed > 0 ? `失败 ${failed} 项` : '',
    ]
      .filter(Boolean)
      .join('、');
  }

  let outlines = 0;
  let clips = 0;
  let guides = 0;
  let assets = 0;
  let preflights = 0;
  let reads = 0;
  let frames = 0;
  let searches = 0;
  let commands = 0;
  let edits = 0;
  let proposes = 0;
  let voices = 0;
  let exports = 0;
  let others = 0;
  for (const t of tools) {
    if (t.toolKey === 'get_work_outline') outlines++;
    else if (t.toolKey === 'inspect_clip') clips++;
    else if (t.toolKey === 'read_skill') guides++;
    else if (t.toolKey === 'get_work_outline.assets') assets++;
    else if (t.toolKey === 'export.preflight') preflights++;
    else if (t.toolKey === 'propose_narration.synthesize') voices++;
    else if (t.toolKey === 'export.video' || t.toolKey === 'export.subtitles') exports++;
    else if (t.icon === 'read') reads++;
    else if (t.icon === 'frame') frames++;
    else if (t.icon === 'search') searches++;
    else if (t.icon === 'command') commands++;
    else if (t.icon === 'edit') edits++;
    else if (t.icon === 'propose') proposes++;
    else others++;
  }
  const parts: string[] = [];
  if (guides > 0) parts.push(`已查阅规范 ${guides} 次`);
  if (outlines > 0) parts.push(outlines === 1 ? '已查看作品大纲' : `已查看大纲 ${outlines} 次`);
  if (assets > 0) parts.push('已查看素材清单');
  if (clips > 0) parts.push(`已检查 ${clips} 个片段`);
  if (reads > 0) parts.push(`已查看 ${reads} 项内容`);
  if (frames > 0) parts.push(`已抽帧 ${frames} 次`);
  if (searches > 0) parts.push(`已检索 ${searches} 次`);
  if (commands > 0) parts.push(`已运行 ${commands} 条命令`);
  if (edits > 0) parts.push(`已修改 ${edits} 处`);
  if (proposes > 0) parts.push(`已提议 ${proposes} 项修改`);
  if (voices > 0) parts.push(`已完成 ${voices} 次配音`);
  if (preflights > 0) parts.push('已完成导出预检');
  if (exports > 0) parts.push(`已导出 ${exports} 项产物`);
  if (others > 0) parts.push(`已调用 ${others} 个工具`);
  if (parts.length > 3) return `${parts.slice(0, 3).join('、')} 等 ${tools.length} 步`;
  return parts.join('、') || `已执行 ${tools.length} 次工具调用`;
}

/** 统计整轮所有工具调用的概括文案。 */
export function summarizeWorkEntries(entries: readonly WorkLogEntry[]): string | undefined {
  const tools = entries.filter((e): e is ToolWorkEntry => e.kind === 'tool_call');
  if (tools.length === 0) return undefined;
  return summarizeToolGroup(tools);
}

/** 将工作日志按连续工具调用切分为独立分组，思考/过程说明与工具组清晰分离。 */
export function buildWorkSections(entries: readonly WorkLogEntry[]): WorkLogSection[] {
  const sections: WorkLogSection[] = [];
  let pendingTools: ToolWorkEntry[] = [];

  const flushTools = () => {
    if (pendingTools.length === 0) return;
    const batch = pendingTools;
    pendingTools = [];
    const first = batch[0];
    const last = batch[batch.length - 1];
    sections.push({
      id: `group:${first?.id ?? 'tools'}`,
      kind: 'tool_group',
      summary: batch.length === 1 && first ? first.label : summarizeToolGroup(batch),
      entries: batch,
      createdAt: last?.createdAt ?? first?.createdAt,
      hasFailure: batch.some((t) => t.failed),
      active: batch.some((t) => t.active),
    });
  };

  for (const entry of entries) {
    if (entry.kind === 'tool_call') {
      pendingTools.push(entry);
    } else {
      flushTools();
      sections.push({ id: entry.id, kind: 'entry', entry });
    }
  }
  flushTools();
  return sections;
}

function computeElapsedMs(startIso?: string, endIso?: string): number | undefined {
  if (!startIso || !endIso) return undefined;
  const s = Date.parse(startIso);
  const e = Date.parse(endIso);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return undefined;
  return Math.max(0, e - s);
}

export type ModificationCardData = Extract<InteractiveCardView, { kind: 'modification' }>['card'];

/** 会话中返修可以跨回合；只沿宿主记录的取代关系串联旧卡，不按标题或相邻位置猜测。 */
export function supersededChains(cards: readonly ModificationCardData[]) {
  const chains = new Map<string, ModificationCardData[]>();
  for (const card of cards) {
    if (card.status !== 'superseded' || !card.supersededByCardId) continue;
    const chain = chains.get(card.cardId) ?? [];
    chain.push(card);
    chains.set(card.cardId, chain);
    chains.set(card.supersededByCardId, chain);
  }
  return chains;
}

/** 单回合内交互卡的保序分段：折叠连续相邻的已接受/已拒绝修改卡，同链旧版共用一行。 */
export type TurnCardSection =
  | {
      readonly kind: 'whole_plan';
      readonly key: string;
      readonly cards: readonly ModificationCardData[];
    }
  | {
      readonly kind: 'settled_group';
      readonly key: string;
      readonly cards: readonly ModificationCardData[];
    }
  | {
      readonly kind: 'card';
      readonly key: string;
      readonly item: InteractiveCardView;
    };

/** 方案可跨回合追加，在最后一条成员消息处展示一次。展开顺序与主进程投影顺序一致。 */
export function groupPlans(cards: readonly ModificationCardData[]) {
  const groups = new Map<string, ModificationCardData[]>();
  for (const card of cards) {
    if (!card.plan) continue;
    const members = groups.get(card.plan.id) ?? [];
    members.push(card);
    groups.set(card.plan.id, members);
  }
  return groups;
}

/**
 * 将单回合内的交互卡按原创建顺序切分为展示分段：
 * - 仅将**连续相邻**的 `accepted` / `rejected` 修改卡合并为一个 `settled_group`，保留自动接受时的紧凑摘要体验；
 * - 同一取代链至少两张旧卡时在最后一张旧卡处显示折叠行，最新卡仍按自身状态展示；
 * - 绝不把后创建的已处理卡提到早先创建的 `superseded` / `withdrawn` / `pending` 卡之前，
 *   保证拒绝或接受任意卡片后，所有折叠行与待审卡的相对顺序始终稳定不翻转。
 */
function isHiddenAutoAcceptedCard(card: ModificationCardData, hideAutoAccepted: boolean): boolean {
  if (card.status !== 'accepted') return false;
  if (card.autoAccepted) return true;
  return hideAutoAccepted && !card.undoOfCardId;
}

export function buildTurnCardSections(
  cards: readonly InteractiveCardView[],
  chains: ReadonlyMap<string, readonly ModificationCardData[]>,
  plans = groupPlans(cards.flatMap((i) => (i.kind === 'modification' ? [i.card] : []))),
  hideAutoAccepted = false,
): TurnCardSection[] {
  const sections: TurnCardSection[] = [];
  let pendingSettled: ModificationCardData[] = [];

  const flushSettled = () => {
    if (pendingSettled.length === 0) return;
    const batch = pendingSettled;
    pendingSettled = [];
    const first = batch[0];
    sections.push({
      kind: 'settled_group',
      key: `settled:${first?.cardId ?? sections.length}`,
      cards: batch,
    });
  };

  cards.forEach((item, index) => {
    if (item.kind === 'modification' && item.card.plan) {
      const members = plans.get(item.card.plan.id);
      if (members?.at(-1)?.cardId === item.card.cardId) {
        const visibleMembers = members.filter(
          (c) => !isHiddenAutoAcceptedCard(c, hideAutoAccepted),
        );
        if (visibleMembers.length === 0) return;
        flushSettled();
        const ended = visibleMembers.every(
          (c) => c.status !== 'pending' && c.status !== 'blocked_by_lock',
        );
        const sorted = [...visibleMembers].sort(
          (a, b) => (a.plan?.index ?? 0) - (b.plan?.index ?? 0),
        );
        const prev = sections.at(-1);
        // 自动接受模式下，同一轮同标题方案每张卡都会立即结案并分到独立 plan.id；
        // 渲染层将连续相邻且已结案的同标题方案合并为一条历史折叠项，避免满屏刷重复“1 张”。
        if (
          ended &&
          prev?.kind === 'whole_plan' &&
          prev.key.startsWith('history:') &&
          prev.cards[0]?.plan?.title === item.card.plan.title
        ) {
          sections[sections.length - 1] = {
            ...prev,
            cards: [...prev.cards, ...sorted],
          };
        } else {
          sections.push({
            kind: 'whole_plan',
            key: (ended ? 'history:' : 'plan:') + item.card.plan.id,
            cards: sorted,
          });
        }
      }
      return;
    }
    if (item.kind === 'modification' && isHiddenAutoAcceptedCard(item.card, hideAutoAccepted)) {
      return;
    }
    if (
      item.kind === 'modification' &&
      (item.card.status === 'accepted' || item.card.status === 'rejected')
    ) {
      pendingSettled.push(item.card);
      return;
    }
    flushSettled();
    if (item.kind === 'modification' && item.card.status === 'superseded') {
      const chain = chains.get(item.card.cardId);
      if (chain && chain.length > 1) {
        if (chain.at(-1)?.cardId === item.card.cardId) {
          sections.push({
            kind: 'settled_group',
            key: 'versions:' + item.card.cardId,
            cards: chain,
          });
        }
        return;
      }
    }
    const key =
      'requestId' in item
        ? item.requestId
        : item.kind === 'modification'
          ? item.card.cardId
          : `item:${index}`;
    sections.push({ kind: 'card', key, item });
  });
  flushSettled();
  return sections;
}

/**
 * 将平铺的会话消息按回合归组（兼容无 turnId/时间戳的历史消息）：
 * - 已完成回合里，最终回复之前的思考、工具调用与中间过渡句统一收进可折叠工作日志；
 * - 过滤 Codex 内部自动审核噪音（Guardian Review）；
 * - 交互卡留在工作日志外层，待确认权限仅在本轮已有对应工具行时省去重复提示。
 */
export function groupTimelineBlocks(
  messages: readonly ChatMessageView[],
  prompting: boolean,
  view?: ReviewView,
): TimelineBlock[] {
  const blocks: TimelineBlock[] = [];
  let pendingAgent: ChatMessageView[] = [];
  let lastUserCreatedAt: string | undefined;

  const flushAgentTurn = (isTailTurn: boolean) => {
    if (pendingAgent.length === 0) return;
    const group = pendingAgent;
    pendingAgent = [];

    const flatItems: { msgId: string; index: number; item: ChatItemViewData; msgTime?: string }[] =
      [];
    const pendingCalls = new Set<string>();
    for (const msg of group) {
      msg.items.forEach((item, index) => {
        if (item.kind === 'permission' && item.response.status === 'pending' && item.toolCallId)
          pendingCalls.add(item.toolCallId);
        // 先过滤再定位最终回复，避免末尾的自审或指令把正文挤入工作日志。
        if (item.kind === 'tool_call' && isInternalNoiseTool(item)) return;
        if (item.kind === 'text' || item.kind === 'thought') {
          const text = stripDirectorDirectives(item.text);
          if (!text.trim()) return;
          item = { ...item, text };
        }
        flatItems.push({
          msgId: msg.id,
          index,
          item,
          ...(msg.createdAt ? { msgTime: msg.createdAt } : {}),
        });
      });
    }

    const active = isTailTurn && prompting;
    const lastToolIndex = flatItems.reduce(
      (last, entry, i) =>
        entry.item.kind === 'tool_call' || entry.item.kind === 'plan' ? i : last,
      -1,
    );
    const lastTextIndex = flatItems.reduce(
      (last, entry, i) => (entry.item.kind === 'text' && entry.item.text.trim() ? i : last),
      -1,
    );

    const terminalTextIndex = active && lastToolIndex > lastTextIndex ? -1 : lastTextIndex;

    const workEntries: WorkLogEntry[] = [];
    const cards: InteractiveCardView[] = [];
    let finalText = '';

    for (let i = 0; i < flatItems.length; i++) {
      const entry = flatItems[i];
      if (!entry) continue;
      const { msgId, index, item, msgTime } = entry;
      const id = `${msgId}:${index}`;
      switch (item.kind) {
        case 'thought':
          if (item.text.trim()) {
            workEntries.push({
              id,
              kind: 'thought',
              text: item.text,
              preview: singleLinePreview(item.text, '思考过程'),
              createdAt: item.createdAt ?? msgTime,
            });
          }
          break;
        case 'tool_call': {
          const display = formatToolCallDisplay(item, view);
          const awaitingPermission = pendingCalls.has(item.toolCallId);
          workEntries.push({
            id: `${msgId}:${item.toolCallId}`,
            kind: 'tool_call',
            tool: item,
            toolKey: display.toolKey,
            awaitingPermission,
            label: awaitingPermission ? '等你确认' : display.label,
            icon: display.icon,
            displayInput: display.displayInput,
            displayOutput: display.displayOutput,
            failed: item.status === 'failed',
            active: item.status === 'pending' || item.status === 'in_progress',
            createdAt: item.completedAt ?? item.startedAt ?? msgTime,
          });
          break;
        }
        case 'plan':
          if (item.entries.length > 0) {
            workEntries.push({
              id,
              kind: 'plan',
              plan: item,
              createdAt: item.updatedAt ?? msgTime,
            });
          }
          break;
        case 'text':
          if (i === terminalTextIndex) {
            finalText = item.text;
          } else if (item.text.trim()) {
            workEntries.push({
              id,
              kind: 'commentary',
              text: item.text,
              preview: singleLinePreview(item.text, '过程说明'),
              createdAt: item.createdAt ?? msgTime,
            });
          }
          break;
        default:
          cards.push(item);
          break;
      }
    }

    const firstMsg = group[0];
    const lastMsg = group[group.length - 1];
    const startedAt = lastUserCreatedAt ?? firstMsg?.createdAt;
    const completedAt = active ? undefined : (lastMsg?.completedAt ?? lastMsg?.createdAt);
    const rawStatus = lastMsg?.status;
    const status: 'running' | 'completed' | 'interrupted' | 'failed' = active
      ? 'running'
      : rawStatus === 'interrupted' || rawStatus === 'failed'
        ? rawStatus
        : 'completed';
    const hasFailure = workEntries.some((e) => e.kind === 'tool_call' && e.failed);

    blocks.push({
      id: firstMsg?.turnId ?? firstMsg?.id ?? 'turn',
      kind: 'agent_turn',
      workEntries,
      workSections: buildWorkSections(workEntries),
      finalText,
      // 等本轮工具行生成后再匹配，避免请求先到或内部工具被过滤时丢失提示。
      cards: cards.filter((card) => {
        if (card.kind !== 'permission' || card.response.status !== 'pending') return true;
        return !workEntries.some(
          (entry) =>
            entry.kind === 'tool_call' &&
            entry.awaitingPermission &&
            entry.tool.toolCallId === card.toolCallId,
        );
      }),
      startedAt,
      completedAt,
      elapsedMs: computeElapsedMs(startedAt, completedAt),
      status,
      summaryText: summarizeWorkEntries(workEntries),
      hasFailure,
    });
  };

  for (const msg of messages) {
    if (msg.role === 'agent') {
      pendingAgent.push(msg);
      continue;
    }
    flushAgentTurn(false);
    const text = msg.items
      .flatMap((it) => (it.kind === 'text' ? [it.text] : []))
      .join('\n')
      .trim();
    if (msg.role === 'user') {
      lastUserCreatedAt = msg.createdAt;
      blocks.push({
        id: msg.id,
        kind: 'user',
        text,
        createdAt: msg.createdAt,
        ...(msg.references && { references: msg.references }),
      });
    } else if (text) {
      blocks.push({ id: msg.id, kind: 'system', text, createdAt: msg.createdAt });
    }
  }
  flushAgentTurn(true);

  return blocks;
}
