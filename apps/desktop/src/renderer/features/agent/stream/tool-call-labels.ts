import type { VideoToolName } from '@linetest/contracts';
import { userError } from '../../../shared/model';
import type { ToolIconCategory, ToolWorkEntry } from './timeline-types';

export type ToolArgs = Record<string, unknown> | undefined;

export function normalizeToolName(raw: string | undefined): string {
  if (!raw) return '';
  // 兼容 `linetest: inspect_work`、`linetest__inspect_work`、`linetest.inspect_work`、`linetest/inspect_work`。
  return raw
    .trim()
    .replace(/^[a-z0-9_-]+(?::\s*|__|\.|\/)/i, '')
    .trim()
    .toLowerCase();
}

export function tryParseJson(raw: string | undefined): Record<string, unknown> | undefined {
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

/** 工具行只解释本次失败。原始返回值留在详情，不从同组其他调用推断重试结果。 */
export function toolFailure(entry: ToolWorkEntry) {
  if (!entry.failed) return;
  const raw = entry.tool.outputText ?? entry.displayOutput;
  if (!raw?.trim()) return;
  const output = entry.displayOutput ?? raw;
  const parsed = tryParseJson(output);
  const message = typeof parsed?.error === 'string' ? parsed.error : parsed?.message;
  const first = (typeof message === 'string' ? message : output).trim().split(/\r?\n/, 1)[0] ?? '';
  const reason = failureSummary(first);
  return { reason, details: reason === raw.trim() ? undefined : raw };
}

function failureSummary(line: string) {
  if (
    /参数校验失败|字段.*[a-z]|invalid (?:arguments?|input|params?)|validation error|unrecognized keys?|expected .+received/i.test(
      line,
    )
  )
    return '这一步提供的信息不符合要求。';
  // 错误前缀带中文时，通用错误处理仍可能放过字段路径、字段枚举和内联堆栈。
  if (/\b[a-z]+_[a-z]+\b(?!\.)|\b[a-z]\w*[,，、]\s*[a-z]|\bat \w+\s*\(|[{}[\]]/i.test(line))
    return '这一步没能完成。';
  const text = userError(line, '这一步没能完成。');
  return text.length > 140 ? text.slice(0, 140) + '…' : text;
}

/** 解包 Codex / Antigravity ACP 对 MCP 工具参数的 `{ server/ServerName, tool/ToolName, arguments/Arguments }` 外层信封。 */
export function unwrapToolArgs(input: ToolArgs): { wrappedToolName?: string; args: ToolArgs } {
  if (!input) return { args: undefined };
  const wrappedToolName =
    typeof input.tool === 'string'
      ? input.tool
      : typeof input.ToolName === 'string'
        ? input.ToolName
        : undefined;
  const inner = input.arguments ?? input.Arguments;
  if (wrappedToolName && inner && typeof inner === 'object' && !Array.isArray(inner)) {
    return { wrappedToolName, args: inner as Record<string, unknown> };
  }
  return { args: input };
}

/** 解包 Codex ACP 对 MCP 返回值的 `{ result: { content: [{ type: 'text', text }] } }` 外层信封。 */
export function unwrapDisplayOutput(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const parsed = tryParseJson(raw);
  const resultObj =
    parsed?.result && typeof parsed.result === 'object' && !Array.isArray(parsed.result)
      ? (parsed.result as Record<string, unknown>)
      : parsed;
  const content = Array.isArray(resultObj?.content) ? resultObj.content : undefined;
  if (!content) return raw;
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
  if (texts.length === 0) return raw;
  const joined = texts.join('\n');
  const inner = tryParseJson(joined);
  return inner ? JSON.stringify(inner, null, 2) : joined;
}

export function unwrapDisplayInput(raw: string | undefined, args: ToolArgs): string | undefined {
  if (!raw) return undefined;
  if (!args) return raw;
  const serialized = JSON.stringify(args, null, 2);
  return serialized === '{}' ? undefined : serialized;
}

type StaticLabelSpec = readonly [
  key: string,
  icon: ToolIconCategory,
  action: string,
  done?: string,
];

const STATIC_LABEL_ROWS: readonly StaticLabelSpec[] = [
  ['inspect_work.skill', 'read', '查阅制作指南'],
  ['inspect_work.templates', 'read', '查看画面模板'],
  ['inspect_work.source', 'read', '查看画面代码'],
  ['inspect_work.provenance', 'read', '核对素材出处'],
  ['inspect_media.import.local', 'propose', '引入本地素材'],
  ['inspect_media.import.plugin', 'propose', '引入素材入库'],
  ['inspect_media.import.generate', 'propose', '生成配图并入库'],
  ['inspect_media.search', 'search', '搜索素材台词与场记'],
  ['inspect_media.doc', 'read', '读取参考文稿'],
  ['edit_timeline.audio', 'propose', '配置背景音乐与音效', '配好背景音乐与音效'],
  ['speak_narration.align', 'propose', '对齐口播与字幕'],
  ['speak_narration.text', 'propose', '整理旁白文案'],
  ['ask_user.pick_files', 'tool', '请你选素材'],
  ['ask_user.transcribe_consent', 'tool', '请你确认云端识别'],
  ['ask_user.record_voice', 'tool', '请你录口播'],
  ['ask_user.form', 'tool', '请你确认几项偏好'],
  ['ask_user.confirm', 'tool', '请你确认'],
  ['export_work.status', 'read', '查询导出进度'],
  ['export_work.preflight', 'read', '执行导出预检', '完成导出预检'],
  ['export_work.publish_text', 'tool', '导出发布文案'],
  ['search_media_library', 'search', '搜索本地素材'],
  ['search_stock_media', 'search', '检索在线素材库'],
  ['web_search', 'search', '搜索网页'],
  ['web_fetch', 'read', '阅读网页'],
  ['update_plan', 'tool', '更新制作计划'],
  ['orchestrator_capabilities', 'read', '查看可用协作模型'],
  ['delegate_task', 'tool', '委派子智能体'],
  ['task_status', 'read', '查询子智能体结果'],
  ['task_cancel', 'tool', '停止子智能体'],
];

export const STATIC_TOOL_LABELS = new Map(
  STATIC_LABEL_ROWS.map(([key, icon, action, done = action]) => [key, { icon, action, done }]),
);

function workOperation(args: Record<string, unknown>): string {
  if (args.skill !== undefined || args.skills || args.listSkills === true)
    return 'inspect_work.skill';
  if (args.templateId || args.templateQuery !== undefined) return 'inspect_work.templates';
  if (args.path || args.includeSource === true) return 'inspect_work.source';
  if (args.source || args.includeProvenance === true) return 'inspect_work.provenance';
  if (args.clipId || args.clipIds) return 'inspect_work.clips';
  return 'inspect_work';
}

function mediaOperation(args: Record<string, unknown>): string {
  const from = args.importFrom;
  if (from && typeof from === 'object' && 'source' in from && typeof from.source === 'string') {
    return 'inspect_media.import.' + from.source;
  }
  if (args.query) return 'inspect_media.search';
  if (args.visualNote || args.shotNotes) return 'inspect_media.notes';
  if (args.folderId && args.relativePath) return 'inspect_media.doc';
  if (args.framesAtSec || args.frameAtSec !== undefined) return 'inspect_media.frames';
  return 'inspect_media';
}

function timelineOperation({ withdrawCardId, ops }: Record<string, unknown>): string {
  if (withdrawCardId) return 'edit_timeline.withdraw';
  if (Array.isArray(ops) && ops.length > 0) {
    if (ops.every((item) => item?.op === 'set_audio')) return 'edit_timeline.audio';
    if (ops.every((item) => item?.op === 'set_style')) return 'edit_timeline.style';
  }
  return 'edit_timeline';
}

const OPERATIONS: Record<VideoToolName, (args: Record<string, unknown>) => string> = {
  inspect_work: workOperation,
  inspect_media: mediaOperation,
  write_scene: (args) => (args.templateId ? 'write_scene.template' : 'write_scene'),
  edit_timeline: timelineOperation,
  speak_narration: (args) => {
    if (args.alignOnly === true) return 'speak_narration.align';
    return args.synthesize === false ? 'speak_narration.text' : 'speak_narration';
  },
  preview_canvas: (args) => {
    if (args.video === true) return 'preview_canvas.video';
    return Array.isArray(args.atSec) ? 'preview_canvas.frames' : 'preview_canvas.storyboard';
  },
  ask_user: (args) => (typeof args.kind === 'string' ? 'ask_user.' + args.kind : 'ask_user'),
  export_work: (args) =>
    typeof args.kind === 'string' ? 'export_work.' + args.kind : 'export_work.video',
  orchestrator_capabilities: () => 'orchestrator_capabilities',
  delegate_task: () => 'delegate_task',
  task_status: () => 'task_status',
  task_cancel: () => 'task_cancel',
};

/** 流式入参可能尚不完整。按主操作选择活动行，附带的大纲、素材和片段不覆盖具体操作。 */
export function directorOperation(name: string, args: ToolArgs): string {
  return Object.hasOwn(OPERATIONS, name) ? OPERATIONS[name as VideoToolName](args ?? {}) : name;
}

export const GENERIC_TOOL_KINDS: Record<string, { icon: ToolIconCategory; action: string }> = {
  read: { icon: 'read', action: '读取文件' },
  execute: { icon: 'command', action: '执行操作' },
  edit: { icon: 'edit', action: '修改文件' },
  delete: { icon: 'edit', action: '删除文件' },
  move: { icon: 'edit', action: '移动文件' },
  search: { icon: 'search', action: '查找内容' },
};
