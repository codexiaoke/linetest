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
      readonly targetName?: string | undefined;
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
      readonly icon: ToolIconCategory;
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
      readonly skills?: ChatMessageView['skills'];
      readonly attachments?: ChatMessageView['attachments'];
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
    { action: '进行口播精剪', done: '完成口播精剪', icon: 'propose' },
  ],
  [
    'propose_auto_edit.vlog_montage',
    { action: '剪辑 Vlog 踩点', done: '完成 Vlog 踩点剪辑', icon: 'propose' },
  ],
  ['propose_narration.align', { action: '对齐口播和字幕', icon: 'propose' }],
  ['request_from_user.pick_files', { action: '请你选素材', icon: 'tool' }],
  ['request_from_user.transcribe_consent', { action: '请你确认云端识别', icon: 'tool' }],
  ['request_from_user.record_voice', { action: '请你录口播', icon: 'tool' }],
  ['request_from_user.form', { action: '请你确认几项偏好', icon: 'tool' }],
  ['read_skill', { action: '查阅制作指南', icon: 'read' }],
  ['search_media_library', { action: '搜索本地素材', icon: 'search' }],
  ['search_assets', { action: '搜索素材台词', icon: 'search' }],
  ['inspect_clip.source', { action: '查看自定义画面', icon: 'read' }],
  [
    'propose_auto_edit.storyboard_draft',
    { action: '生成全片分镜粗剪', done: '生成全片分镜粗剪', icon: 'propose' },
  ],
  [
    'propose_auto_edit.audio_package',
    { action: '配置背景音乐与音效', done: '配好背景音乐与音效', icon: 'propose' },
  ],
  ['propose_scene.template', { action: '套用画面模板', done: '套用画面模板', icon: 'propose' }],
  ['add_media.local', { action: '引入本地素材', done: '引入本地素材', icon: 'propose' }],
  ['add_media.plugin', { action: '引入素材并入库', done: '引入并归档素材', icon: 'propose' }],
  ['add_media.generate', { action: '生成配图并入库', done: '生成并归档图片', icon: 'propose' }],
  ['search_stock_media', { action: '检索在线素材库', done: '检索在线素材库', icon: 'search' }],
  [
    'propose_auto_edit.portrait_reflow',
    { action: '进行 9:16 竖屏重排', done: '完成 9:16 竖屏重排', icon: 'propose' },
  ],
  [
    'propose_auto_edit.silent_pacing',
    { action: '安排字幕显示节奏', done: '排好字幕显示节奏', icon: 'propose' },
  ],
  [
    'propose_auto_edit.trim_capture_idles',
    { action: '裁剪录屏停顿', done: '裁剪录屏停顿', icon: 'propose' },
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
  targetName?: string | undefined;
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
      label: verb(`正在预览${scope}动态效果`, `已预览${scope}动态效果`, `预览${scope}动态效果失败`),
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
        label: verb(`正在调整 · ${text}`, `已调整 · ${text}`, `调整失败 · ${text}`),
        icon: 'propose',
        toolKey: name,
        displayInput,
        displayOutput,
      };
    }
  }
  if (name === 'propose_timeline_edit') {
    return {
      label: verb('正在调整时间轴', '已调整时间轴', '调整时间轴失败'),
      icon: 'propose',
      toolKey: 'propose_timeline_edit',
      displayInput,
      displayOutput,
    };
  }
  if (name === 'propose_timeline_edit.effect') {
    return {
      label: verb('正在添加转场与效果', '已添加转场与效果', '添加转场与效果失败'),
      icon: 'propose',
      toolKey: 'propose_timeline_edit.effect',
      displayInput,
      displayOutput,
    };
  }
  if (name === 'propose_scene.primitive') {
    return {
      label: verb('正在制作原理画面', '已制作原理画面', '制作原理画面失败'),
      icon: 'propose',
      toolKey: 'propose_scene.primitive',
      displayInput,
      displayOutput,
    };
  }
  if (name === 'propose_custom_scene') {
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
      displayInput,
      displayOutput,
    };
  }
  if (name === 'propose_scene.refresh_templates') {
    return {
      label: verb('正在刷新画面模板', '已刷新画面模板', '刷新画面模板失败'),
      icon: 'propose',
      toolKey: 'propose_scene.refresh_templates',
      displayInput,
      displayOutput,
    };
  }
  if (name === 'propose_narration.text') {
    return {
      label: verb('正在整理旁白文案', '已整理旁白文案', '整理旁白文案失败'),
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

interface SummaryClause {
  readonly priority: 0 | 1 | 2;
  readonly rank: number;
  readonly firstIndex: number;
  readonly text: string;
  readonly icon: ToolIconCategory;
}

/**
 * 参考 T3 Code `summarizeToolGroup`（成果优先 + 对象去重 + 最多保留 2 项）：
 * - 有创作成果（做画面/配音/配乐/转场/成片剪辑/导出）时直接报成果，吞掉顺带的查规范、看大纲与抽帧；
 * - 同一幕画面反复打磨按幕名去重，绝不凑一长串最后截成 `...`；
 * - 图标跟随主阶段切换（创作 ✨ / 预览 🖼 / 查阅 👁 / 搜索 🔍），不再永远显示扳手。
 */
export function summarizeToolGroupPresentation(tools: readonly ToolWorkEntry[]): {
  summary: string;
  icon: ToolIconCategory;
} {
  if (tools.length === 1 && tools[0]) {
    return { summary: tools[0].label, icon: tools[0].icon };
  }

  const activeTools = tools.filter((entry) => entry.active);
  const failedCount = tools.filter((entry) => entry.failed).length;
  const latestActive = activeTools[activeTools.length - 1];
  if (latestActive) {
    const suffix = failedCount > 0 ? `（${failedCount} 项未成功）` : '';
    return { summary: `${latestActive.label}${suffix}`, icon: latestActive.icon };
  }

  let exportCount = 0;
  let exportFirst = -1;
  let exportVideo = false;
  let exportSubs = false;

  let autoEditLabel: string | undefined;
  let autoEditFirst = -1;

  let voiceCount = 0;
  let voiceFirst = -1;
  let voiceAlign = false;

  const sceneTitles: string[] = [];
  const sceneTitleSet = new Set<string>();
  let sceneCalls = 0;
  let sceneFirst = -1;

  let audioPkg = false;
  let audioPkgFirst = -1;

  let effectCount = 0;
  let effectFirst = -1;

  let timelineEditCount = 0;
  let timelineFirst = -1;

  let narrationText = false;
  let narrationTextFirst = -1;

  let previewVideo = false;
  let previewCheck = false;
  let previewFirst = -1;
  let preflight = false;
  let preflightFirst = -1;

  let guideCount = 0;
  let guideFirst = -1;
  let outlineOrAsset = false;
  let clipCount = 0;
  let workReadFirst = -1;
  let searchCount = 0;
  let searchFirst = -1;
  let otherReads = 0;
  let otherReadFirst = -1;
  let otherOps = 0;
  let otherOpFirst = -1;

  const recordFirst = (current: number, index: number) => (current === -1 ? index : current);

  tools.forEach((t, i) => {
    if (t.failed) return;
    switch (t.toolKey) {
      case 'export.video':
        exportVideo = true;
        exportCount++;
        exportFirst = recordFirst(exportFirst, i);
        break;
      case 'export.subtitles':
        exportSubs = true;
        exportCount++;
        exportFirst = recordFirst(exportFirst, i);
        break;
      case 'export.cover':
      case 'export.publish_text':
        exportCount++;
        exportFirst = recordFirst(exportFirst, i);
        break;
      case 'propose_auto_edit.vlog_montage':
        autoEditLabel = '完成了 Vlog 踩点剪辑';
        autoEditFirst = recordFirst(autoEditFirst, i);
        break;
      case 'propose_auto_edit.talking_head_cut':
        autoEditLabel = '完成了口播精剪';
        autoEditFirst = recordFirst(autoEditFirst, i);
        break;
      case 'propose_auto_edit.storyboard_draft':
        autoEditLabel = '生成了全片分镜粗剪';
        autoEditFirst = recordFirst(autoEditFirst, i);
        break;
      case 'propose_auto_edit.portrait_reflow':
        autoEditLabel = '完成了 9:16 竖屏重排';
        autoEditFirst = recordFirst(autoEditFirst, i);
        break;
      case 'propose_auto_edit.trim_capture_idles':
        autoEditLabel = '裁剪了录屏停顿';
        autoEditFirst = recordFirst(autoEditFirst, i);
        break;
      case 'propose_auto_edit.silent_pacing':
        autoEditLabel = '排好了字幕节奏';
        autoEditFirst = recordFirst(autoEditFirst, i);
        break;
      case 'propose_narration.synthesize':
        voiceCount++;
        voiceFirst = recordFirst(voiceFirst, i);
        break;
      case 'propose_narration.align':
        voiceAlign = true;
        voiceFirst = recordFirst(voiceFirst, i);
        break;
      case 'propose_custom_scene':
      case 'propose_scene.primitive':
      case 'propose_scene.template':
      case 'propose_scene.refresh_templates':
      case 'add_media.plugin':
      case 'add_media.generate':
        sceneCalls++;
        sceneFirst = recordFirst(sceneFirst, i);
        if (t.targetName && !sceneTitleSet.has(t.targetName)) {
          sceneTitleSet.add(t.targetName);
          sceneTitles.push(t.targetName);
        }
        break;
      case 'propose_auto_edit.audio_package':
        audioPkg = true;
        audioPkgFirst = recordFirst(audioPkgFirst, i);
        break;
      case 'propose_timeline_edit.effect':
        effectCount++;
        effectFirst = recordFirst(effectFirst, i);
        break;
      case 'propose_timeline_edit':
        timelineEditCount++;
        timelineFirst = recordFirst(timelineFirst, i);
        break;
      case 'propose_narration.text':
        narrationText = true;
        narrationTextFirst = recordFirst(narrationTextFirst, i);
        break;
      case 'preview.video':
        previewVideo = true;
        previewFirst = recordFirst(previewFirst, i);
        break;
      case 'preview.frames':
      case 'preview.storyboard':
        previewCheck = true;
        previewFirst = recordFirst(previewFirst, i);
        break;
      case 'export.preflight':
        preflight = true;
        preflightFirst = recordFirst(preflightFirst, i);
        break;
      case 'read_skill':
        guideCount++;
        guideFirst = recordFirst(guideFirst, i);
        break;
      case 'get_work_outline':
      case 'get_work_outline.assets':
      case 'inspect_asset':
      case 'inspect_asset.frames':
        outlineOrAsset = true;
        workReadFirst = recordFirst(workReadFirst, i);
        break;
      case 'inspect_clip':
      case 'inspect_clip.source':
      case 'inspect_clip.provenance':
        clipCount++;
        workReadFirst = recordFirst(workReadFirst, i);
        break;
      case 'search_assets':
      case 'search_media_library':
      case 'search_stock_media':
        searchCount++;
        searchFirst = recordFirst(searchFirst, i);
        break;
      default:
        if (t.icon === 'search') {
          searchCount++;
          searchFirst = recordFirst(searchFirst, i);
        } else if (t.icon === 'read') {
          otherReads++;
          otherReadFirst = recordFirst(otherReadFirst, i);
        } else if (t.icon === 'frame') {
          previewCheck = true;
          previewFirst = recordFirst(previewFirst, i);
        } else if (t.icon === 'propose' || t.icon === 'edit') {
          timelineEditCount++;
          timelineFirst = recordFirst(timelineFirst, i);
        } else {
          otherOps++;
          otherOpFirst = recordFirst(otherOpFirst, i);
        }
        break;
    }
  });

  const clauses: SummaryClause[] = [];

  // Priority 0：真正产出创作成果
  if (exportCount > 0) {
    const text =
      exportVideo && exportSubs
        ? '导出了成片与字幕'
        : exportVideo
          ? '导出了 MP4 成片'
          : exportSubs
            ? '导出了字幕文件'
            : `导出了 ${exportCount} 项产物`;
    clauses.push({ priority: 0, rank: 0, firstIndex: exportFirst, text, icon: 'propose' });
  }
  if (autoEditLabel) {
    clauses.push({
      priority: 0,
      rank: 1,
      firstIndex: autoEditFirst,
      text: autoEditLabel,
      icon: 'propose',
    });
  }
  if (sceneCalls > 0) {
    let text: string;
    if (sceneTitles.length === 1 && sceneTitles[0]) {
      text = sceneCalls > 1 ? `制作并打磨了「${sceneTitles[0]}」` : `制作了「${sceneTitles[0]}」`;
    } else if (sceneTitles.length > 1 && sceneTitles[0]) {
      const first = sceneTitles[0];
      text =
        first.length <= 10
          ? `制作了「${first}」等 ${sceneTitles.length} 幕画面`
          : `制作了 ${sceneTitles.length} 幕画面`;
    } else {
      text = sceneCalls === 1 ? '制作了新画面' : `制作了 ${sceneCalls} 个画面`;
    }
    clauses.push({ priority: 0, rank: 2, firstIndex: sceneFirst, text, icon: 'propose' });
  }
  if (voiceCount > 0 || voiceAlign) {
    const text =
      voiceCount > 0 && voiceAlign
        ? '配好了旁白并对齐字幕'
        : voiceCount > 0
          ? '配好了旁白声音'
          : '对齐了口播与字幕';
    clauses.push({ priority: 0, rank: 3, firstIndex: voiceFirst, text, icon: 'propose' });
  }
  if (audioPkg && effectCount > 0) {
    clauses.push({
      priority: 0,
      rank: 4,
      firstIndex: Math.min(audioPkgFirst, effectFirst),
      text: '配好了转场与音乐',
      icon: 'propose',
    });
  } else if (audioPkg) {
    clauses.push({
      priority: 0,
      rank: 4,
      firstIndex: audioPkgFirst,
      text: '配好了音乐与音效',
      icon: 'propose',
    });
  } else if (effectCount > 0) {
    clauses.push({
      priority: 0,
      rank: 4,
      firstIndex: effectFirst,
      text: '添加了转场与效果',
      icon: 'propose',
    });
  }
  if (timelineEditCount > 0) {
    clauses.push({
      priority: 0,
      rank: 5,
      firstIndex: timelineFirst,
      text: '调整了时间轴',
      icon: 'propose',
    });
  }
  if (narrationText) {
    clauses.push({
      priority: 0,
      rank: 6,
      firstIndex: narrationTextFirst,
      text: '整理了旁白文案',
      icon: 'propose',
    });
  }

  // Priority 1：预览与质量检查
  if (preflight && (previewVideo || previewCheck)) {
    clauses.push({
      priority: 1,
      rank: 0,
      firstIndex: Math.min(preflightFirst, previewFirst),
      text: '预览并完成了导出检查',
      icon: 'frame',
    });
  } else if (preflight) {
    clauses.push({
      priority: 1,
      rank: 0,
      firstIndex: preflightFirst,
      text: '完成了导出预检',
      icon: 'read',
    });
  } else if (previewVideo && previewCheck) {
    clauses.push({
      priority: 1,
      rank: 1,
      firstIndex: previewFirst,
      text: '预览并检查了成片画面',
      icon: 'frame',
    });
  } else if (previewVideo) {
    clauses.push({
      priority: 1,
      rank: 1,
      firstIndex: previewFirst,
      text: '预览了动态效果',
      icon: 'frame',
    });
  } else if (previewCheck) {
    clauses.push({
      priority: 1,
      rank: 1,
      firstIndex: previewFirst,
      text: '抽帧检查了画面',
      icon: 'frame',
    });
  }

  // Priority 2：准备与查阅
  const hasWorkRead = outlineOrAsset || clipCount > 0;
  if (guideCount > 0 && hasWorkRead) {
    clauses.push({
      priority: 2,
      rank: 0,
      firstIndex: Math.min(guideFirst, workReadFirst),
      text: '查阅了制作指南与作品信息',
      icon: 'read',
    });
  } else if (guideCount > 0) {
    clauses.push({
      priority: 2,
      rank: 0,
      firstIndex: guideFirst,
      text: '查阅了制作指南',
      icon: 'read',
    });
  } else if (hasWorkRead) {
    const text =
      outlineOrAsset && clipCount > 0
        ? '查看了作品结构与片段'
        : outlineOrAsset
          ? '查看了作品大纲与素材'
          : `查看了 ${clipCount} 个片段`;
    clauses.push({ priority: 2, rank: 1, firstIndex: workReadFirst, text, icon: 'read' });
  }
  if (searchCount > 0) {
    clauses.push({
      priority: 2,
      rank: 2,
      firstIndex: searchFirst,
      text: '检索了相关资料',
      icon: 'search',
    });
  }
  if (otherReads > 0 && !hasWorkRead && guideCount === 0) {
    clauses.push({
      priority: 2,
      rank: 3,
      firstIndex: otherReadFirst,
      text: '查阅了相关内容',
      icon: 'read',
    });
  }
  if (otherOps > 0) {
    clauses.push({
      priority: 2,
      rank: 4,
      firstIndex: otherOpFirst,
      text: `处理了 ${otherOps} 项操作`,
      icon: 'tool',
    });
  }

  const bestPriority = clauses.reduce<number>(
    (min, clause) => Math.min(min, clause.priority),
    Infinity,
  );
  const chosen = clauses
    .filter((clause) => clause.priority === bestPriority)
    .sort((a, b) => a.rank - b.rank || a.firstIndex - b.firstIndex)
    .slice(0, 2)
    .sort((a, b) => a.firstIndex - b.firstIndex);

  const failureNote = failedCount > 0 ? `（${failedCount} 项未成功）` : '';
  const primary = chosen[0];
  if (!primary) {
    return {
      summary: failedCount > 0 ? `有 ${failedCount} 步未成功` : `完成了 ${tools.length} 步处理`,
      icon: 'tool',
    };
  }
  return {
    summary: chosen.map((c) => c.text).join('、') + failureNote,
    icon: primary.icon,
  };
}

/** 将一组工具调用汇总成结果导向的简洁中文概括。 */
export function summarizeToolGroup(tools: readonly ToolWorkEntry[]): string {
  return summarizeToolGroupPresentation(tools).summary;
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
    const presentation = summarizeToolGroupPresentation(batch);
    sections.push({
      id: `group:${first?.id ?? 'tools'}`,
      kind: 'tool_group',
      summary: presentation.summary,
      icon: presentation.icon,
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
            ...(display.targetName ? { targetName: display.targetName } : {}),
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
        ...(msg.skills && { skills: msg.skills }),
        ...(msg.attachments && { attachments: msg.attachments }),
      });
    } else if (text) {
      blocks.push({ id: msg.id, kind: 'system', text, createdAt: msg.createdAt });
    }
  }
  flushAgentTurn(true);

  return blocks;
}
