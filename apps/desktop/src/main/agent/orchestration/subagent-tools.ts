import type { RequestPermissionRequest } from '@agentclientprotocol/sdk';
import {
  BuiltinDirectorToolSchemas,
  SUBAGENT_READ_ONLY_VIDEO_TOOLS,
  type SubagentActivityItem,
  type SubagentReadOnlyVideoToolName,
  type SubagentRole,
  type ToolCallItem,
} from '@linetest/contracts';
import { readOnlyVideoToolSpec } from '../../../acp-bridge/compact-tools.js';
import type { ToolCallPatch } from '../../domains/work/index.js';
import { richDirectorParameters } from '../runtime/tool-schema-rich.js';
import type { DirectorTool } from '../runtime/tool-content.js';

const READ_ONLY_VIDEO_SET = new Set<string>(SUBAGENT_READ_ONLY_VIDEO_TOOLS);
const READ_ONLY_WEB_SET = new Set<string>(['web_search', 'web_fetch']);

const ROLE_HINTS: Record<SubagentRole, string> = {
  review: '独立审片时先看实际画面，再按需查工程。只审稿件或时间轴时直接核对相应内容。',
  research: '重点核实事实、梳理结构与背景资料，明确区分已核实信息与不确定项。',
  design: '重点聚焦视觉构图、配色层级、动效节奏与信息可视化表达，给出落地的设计方案。',
  script: '重点聚焦旁白稿、开场钩子、段落节奏与结尾收束，直接交付可配音的成稿或改写版。',
  general: '紧扣主导演委派的目标直接给出具体、结构化的结论与建议。',
};

/** 生成子智能体系统提示：要求先用只读工具核实当前作品，禁止声称已修改工程。 */
export function buildSubagentSystemPrompt(
  role: SubagentRole = 'general',
  supportsImages = false,
  reviewSkill?: string,
): string {
  if (role === 'review') {
    return [
      '你是 Linetest 的只读审片子智能体（无主对话历史，可用 `preview_canvas`、`inspect_work`、`inspect_media` 直接取证，勿向用户索要材料，勿改工程或导出）。',
      reviewSkill
        ? '【film-review】\n' + reviewSkill
        : '请用 inspect_work({skill:"film-review"}) 读取审片方法。',
      supportsImages
        ? '只对实际收到的画面下结论，用简体中文直接交付。'
        : '当前通道无法接收图片，仅作结构审阅。明确说明未看画面，不能据此判定画面通过。用简体中文直接交付。',
    ].join('\n');
  }
  return [
    '你是 Linetest 中由主导演委派的子智能体。你没有主对话上下文，但可以直接调用只读工具检查当前作品：',
    '- `inspect_work`：读取作品大纲、轨道片段、时间轴、字幕/旁白、画面源码（`path` 或 `includeSource: true`）与导演技能。',
    '- `inspect_media`：只读查看素材场记、台词与原片帧（禁止导入素材或写入场记）。',
    '- `preview_canvas`：查看当前分镜与画布抽帧。',
    '只要任务涉及评价、审片、改稿、画面建议或核对当前视频，先看本轮随附的实际预览或用上述工具取证再回答，绝不要向用户索要原文或凭空猜测。',
    ROLE_HINTS[role],
    '你仅有只读权限，不要尝试修改工程、生成修改卡或声称已经改好了视频。用简体中文直接交付清晰结论。',
  ].join('\n');
}

/** 内置子智能体工具清单：只读作品工具（隐藏写入字段）+ 按配置开启的只读联网工具。 */
export function buildSubagentTools(webEnabled: boolean): DirectorTool[] {
  const tools: DirectorTool[] = SUBAGENT_READ_ONLY_VIDEO_TOOLS.map((name) => {
    const spec = readOnlyVideoToolSpec(name);
    return {
      name,
      description: spec.description,
      parameters: spec.parameters,
    };
  });
  if (webEnabled) {
    for (const name of ['web_search', 'web_fetch'] as const) {
      tools.push({
        name,
        description: BuiltinDirectorToolSchemas[name].description,
        parameters: richDirectorParameters(BuiltinDirectorToolSchemas[name].input),
      });
    }
  }
  return tools;
}

export function isSubagentReadOnlyVideoTool(name: string): name is SubagentReadOnlyVideoToolName {
  return READ_ONLY_VIDEO_SET.has(name);
}

/** 校验子智能体只读边界：拦截任何写入型工具与 `inspect_media` 写入参数。 */
export function assertSubagentReadOnlyCall(
  name: string,
  args: unknown,
  webEnabled: boolean,
): 'video' | 'web' {
  if (READ_ONLY_VIDEO_SET.has(name)) {
    if (
      name === 'inspect_media' &&
      args &&
      typeof args === 'object' &&
      ('importFrom' in args || 'visualNote' in args || 'shotNotes' in args)
    ) {
      throw new Error('子智能体仅可只读查看素材，不可导入素材或写入场记');
    }
    return 'video';
  }
  if (READ_ONLY_WEB_SET.has(name)) {
    if (!webEnabled) throw new Error('联网查资料已关闭，请基于作品已有内容完成任务');
    return 'web';
  }
  throw new Error('子智能体仅有只读检查权限，不可调用工具：' + name);
}

const STATIC_TOOL_PROGRESS: Record<string, string> = {
  preview_canvas: '正在预览成片画面',
  web_search: '正在搜索网页资料',
  web_fetch: '正在阅读网页正文',
};

function inspectWorkProgress(rec?: Record<string, unknown>): string {
  if (rec?.path || rec?.includeSource === true) return '正在查看画面源码';
  if (rec?.clipId || rec?.clipIds) return '正在查看片段详情';
  if (rec?.skill || rec?.skills) return '正在查阅制作指南';
  return '正在查看作品概况';
}

function inspectMediaProgress(rec?: Record<string, unknown>): string {
  if (rec?.framesAtSec || rec?.frameAtSec !== undefined) return '正在查看原片画面';
  if (rec?.query) return '正在搜索素材台词';
  return '正在查看素材信息';
}

/** 为主对话单行预览生成简短中文工具进度文案。 */
export function subagentToolProgressLabel(name: string, args?: unknown): string {
  const rec =
    args && typeof args === 'object' && !Array.isArray(args)
      ? (args as Record<string, unknown>)
      : undefined;
  const cleanName = name.replace(/^[a-z0-9_-]+(?::\s*|__|\.|\/)/iu, '').toLowerCase();
  if (cleanName === 'inspect_work') return inspectWorkProgress(rec);
  if (cleanName === 'inspect_media') return inspectMediaProgress(rec);
  return STATIC_TOOL_PROGRESS[cleanName] ?? '正在检查作品';
}

const OPTIONAL_TOOL_KEYS = [
  'title',
  'name',
  'toolKind',
  'status',
  'inputText',
  'outputText',
] as const;

function pickToolPatchFields(patch: ToolCallPatch): Partial<ToolCallItem> {
  const fields: Partial<ToolCallItem> = {};
  for (const key of OPTIONAL_TOOL_KEYS) {
    const value = patch[key];
    if (value !== undefined) Object.assign(fields, { [key]: value });
  }
  if (patch.locations !== undefined) fields.locations = [...patch.locations];
  return fields;
}

export interface SubagentLiveProgress {
  readonly text: string;
  readonly progress: string;
  readonly items: readonly SubagentActivityItem[];
}

/** 维护单个子智能体回合内的思考与工具轨迹，输出不可变脱敏快照供实时预览和落盘。 */
export class SubagentActivityTracker {
  private readonly list: SubagentActivityItem[] = [];
  private text = '';
  private progress = '';
  private receivedFrames = false;

  /** 只记录真正传给子智能体的画布图片。视频路径、素材图、灰度体检和纯文字回执均不算看片。 */
  observePreview(name: string, value: unknown) {
    if (name !== 'preview_canvas') return;
    const data = asRecord(value);
    if (
      data?.contactSheet ||
      (Array.isArray(data?.sheets) && data.sheets.some((sheet) => asRecord(sheet)?.image)) ||
      (Array.isArray(data?.frames) && data.frames.some((frame) => asRecord(frame)?.image))
    ) {
      this.receivedFrames = true;
      this.onPreview?.(value);
    }
  }

  /** 能看图的模型也可能一次图都没取到，主导演不能把这种评审当作画面验收。 */
  result(role: SubagentRole | undefined) {
    const { text, items } = this.snapshot();
    if (role === 'review' && !this.receivedFrames && text.trim())
      return { text: '【未收到成片画面，仅作结构审阅】\n' + text, items };
    return { text, items };
  }

  constructor(
    private readonly clean: (value: string) => string,
    private readonly onPreview?: (value: unknown) => void,
  ) {}

  appendText(delta: string) {
    if (!delta) return;
    this.text += delta;
  }

  appendThought(delta: string) {
    if (!delta) return;
    this.progress = '正在思考…';
    const last = this.list.at(-1);
    if (last?.kind === 'thought') {
      this.list[this.list.length - 1] = { ...last, text: this.clean(last.text + delta) };
      return;
    }
    this.list.push({
      kind: 'thought',
      text: this.clean(delta),
      createdAt: new Date().toISOString(),
    });
  }

  upsertTool(patch: ToolCallPatch, progressLabel?: string) {
    const now = new Date().toISOString();
    const running = patch.status === 'pending' || patch.status === 'in_progress';
    if (progressLabel && running) this.progress = progressLabel;
    const index = this.list.findIndex(
      (item): item is ToolCallItem =>
        item.kind === 'tool_call' && item.toolCallId === patch.toolCallId,
    );
    const done = patch.status === 'completed' || patch.status === 'failed';
    const fields = pickToolPatchFields(patch);
    if (index >= 0) {
      const prev = this.list[index] as ToolCallItem;
      this.list[index] = {
        ...prev,
        ...fields,
        ...(done && !prev.completedAt && { completedAt: now }),
      };
      return;
    }
    this.list.push({
      kind: 'tool_call',
      toolCallId: patch.toolCallId,
      title: patch.title ?? patch.name ?? 'tool',
      status: patch.status ?? 'in_progress',
      startedAt: now,
      ...fields,
      ...(done && { completedAt: now }),
    });
  }

  get rawText(): string {
    return this.text;
  }

  snapshot(): SubagentLiveProgress {
    return {
      text: this.clean(this.text),
      progress: this.progress,
      items: this.list.map((item) => ({ ...item })),
    };
  }
}

const PERSISTENT_PERMISSION_IDS = new Set([
  'allow_always',
  'allow_session',
  'allow_for_session',
  'allow_permissions_session',
  'accept_execpolicy_amendment',
]);

const UNSAFE_SUBAGENT_INPUT_KEYS = [
  'CommandLine',
  'command',
  'cmd',
  'argv',
  'script',
  'file',
  'file_path',
  'filePath',
  'Path',
] as const;

const LINETEST_MCP_NAME_RE = /^(?:mcp__)?linetest(?:__|\s*[:./]\s*)([a-z0-9_]+)$/iu;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** 判断 ACP 工具调用是否携带文件修改、diff 或本机命令/文件参数，子智能体权限门禁必须无条件拦截。 */
export function isUnsafeSubagentToolCall(call: RequestPermissionRequest['toolCall']): boolean {
  if (call.kind === 'edit' || call.kind === 'delete' || call.kind === 'move') return true;
  if (call.content?.some((item) => item.type === 'diff')) return true;
  const raw = asRecord(call.rawInput);
  return Boolean(raw && UNSAFE_SUBAGENT_INPUT_KEYS.some((key) => key in raw));
}

function extractStructuredLinetestMcp(
  raw: Record<string, unknown>,
): { tool: string; args: unknown } | null | undefined {
  const server = raw.ServerName ?? raw.server;
  const tool = raw.ToolName ?? raw.tool;
  if (server === undefined && tool === undefined) return undefined;
  if (server !== 'linetest' || typeof tool !== 'string') return null;
  return { tool, args: raw.Arguments ?? raw.arguments };
}

function extractNamedLinetestMcp(
  call: RequestPermissionRequest['toolCall'],
): { tool: string; args: unknown } | null {
  const meta = asRecord(call._meta);
  const claudeMeta = asRecord(meta?.claudeCode);
  const candidates = [Reflect.get(call, 'name'), claudeMeta?.toolName, meta?.toolName, call.title];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const match = LINETEST_MCP_NAME_RE.exec(candidate.trim());
    if (match?.[1]) return { tool: match[1], args: call.rawInput };
  }
  return null;
}

function isAllowedSubagentMcpCall(call: RequestPermissionRequest['toolCall']): boolean {
  if (isUnsafeSubagentToolCall(call)) return false;
  const raw = asRecord(call.rawInput);
  const structured = raw ? extractStructuredLinetestMcp(raw) : undefined;
  const extracted = structured !== undefined ? structured : extractNamedLinetestMcp(call);
  if (!extracted) return false;
  try {
    return assertSubagentReadOnlyCall(extracted.tool, extracted.args, false) === 'video';
  } catch {
    return false;
  }
}

/**
 * 外部 ACP 子智能体的权限门禁：仅放行单次（allow_once）调用 Linetest 只读 MCP 工具，
 * 拒绝一切长期授权、本机命令、外部 MCP、文件读写及写入型工具参数。
 */
export function decideSubagentPermission(
  req: RequestPermissionRequest,
  activeSessionId: string | undefined,
  reported?: RequestPermissionRequest['toolCall'],
) {
  const canUseReported = Boolean(
    !req.toolCall.rawInput && !req.toolCall.title && reported && isAllowedSubagentMcpCall(reported),
  );
  const allowed =
    Boolean(activeSessionId && req.sessionId === activeSessionId) &&
    !isUnsafeSubagentToolCall(req.toolCall) &&
    (isAllowedSubagentMcpCall(req.toolCall) || canUseReported);
  if (allowed) {
    const once = req.options.find(
      (o) => o.kind === 'allow_once' && !PERSISTENT_PERMISSION_IDS.has(o.optionId),
    );
    if (once) return { outcome: { outcome: 'selected' as const, optionId: once.optionId } };
  }
  const rejections = req.options.filter(
    (o) => o.kind === 'reject_once' && !PERSISTENT_PERMISSION_IDS.has(o.optionId),
  );
  const reject = rejections.find((o) => o.optionId === 'decline') ?? rejections[0];
  return {
    outcome: reject
      ? { outcome: 'selected' as const, optionId: reject.optionId }
      : { outcome: 'cancelled' as const },
  };
}
