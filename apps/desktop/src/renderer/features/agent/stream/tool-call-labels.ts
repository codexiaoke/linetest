import type { ToolIconCategory } from './timeline-types';

export type ToolArgs = Record<string, unknown> | undefined;

export function normalizeToolName(raw: string | undefined): string {
  if (!raw) return '';
  // 兼容 `linetest: inspect_clip`、`linetest__inspect_clip`、`linetest.inspect_clip`、`linetest/inspect_clip`。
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

/** 解包 Codex ACP 对 MCP 工具参数的 `{ server, tool, arguments }` 外层信封。 */
export function unwrapToolArgs(input: ToolArgs): { wrappedToolName?: string; args: ToolArgs } {
  if (!input) return { args: undefined };
  if (
    typeof input.tool === 'string' &&
    input.arguments &&
    typeof input.arguments === 'object' &&
    !Array.isArray(input.arguments)
  ) {
    return { wrappedToolName: input.tool, args: input.arguments as Record<string, unknown> };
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
  ing: string,
  done: string,
  err: string,
  icon: ToolIconCategory,
];

const STATIC_LABEL_ROWS: readonly StaticLabelSpec[] = [
  [
    'propose_auto_edit.talking_head_cut',
    '正在进行口播精剪',
    '已完成口播精剪',
    '进行口播精剪失败',
    'propose',
  ],
  [
    'propose_auto_edit.vlog_montage',
    '正在剪辑 Vlog 踩点',
    '已完成 Vlog 踩点剪辑',
    '剪辑 Vlog 踩点失败',
    'propose',
  ],
  [
    'propose_narration.align',
    '正在对齐口播和字幕',
    '已对齐口播和字幕',
    '对齐口播和字幕失败',
    'propose',
  ],
  ['request_from_user.pick_files', '正在请你选素材', '已请你选素材', '请你选素材失败', 'tool'],
  [
    'request_from_user.transcribe_consent',
    '正在请你确认云端识别',
    '已请你确认云端识别',
    '请你确认云端识别失败',
    'tool',
  ],
  ['request_from_user.record_voice', '正在请你录口播', '已请你录口播', '请你录口播失败', 'tool'],
  [
    'request_from_user.form',
    '正在请你确认几项偏好',
    '已请你确认几项偏好',
    '请你确认几项偏好失败',
    'tool',
  ],
  ['read_skill', '正在查阅制作指南', '已查阅制作指南', '查阅制作指南失败', 'read'],
  ['search_media_library', '正在搜索本地素材', '已搜索本地素材', '搜索本地素材失败', 'search'],
  ['search_assets', '正在搜索素材台词', '已搜索素材台词', '搜索素材台词失败', 'search'],
  ['inspect_clip.source', '正在查看自定义画面', '已查看自定义画面', '查看自定义画面失败', 'read'],
  [
    'propose_auto_edit.storyboard_draft',
    '正在生成全片分镜粗剪',
    '已生成全片分镜粗剪',
    '生成全片分镜粗剪失败',
    'propose',
  ],
  [
    'propose_auto_edit.audio_package',
    '正在配置背景音乐与音效',
    '已配好背景音乐与音效',
    '配置背景音乐与音效失败',
    'propose',
  ],
  ['propose_scene.template', '正在套用画面模板', '已套用画面模板', '套用画面模板失败', 'propose'],
  ['add_media.local', '正在引入本地素材', '已引入本地素材', '引入本地素材失败', 'propose'],
  ['add_media.plugin', '正在引入素材并入库', '已引入并归档素材', '引入素材并入库失败', 'propose'],
  ['add_media.generate', '正在生成配图并入库', '已生成并归档图片', '生成配图并入库失败', 'propose'],
  ['search_stock_media', '正在检索在线素材库', '已检索在线素材库', '检索在线素材库失败', 'search'],
  [
    'propose_auto_edit.portrait_reflow',
    '正在进行 9:16 竖屏重排',
    '已完成 9:16 竖屏重排',
    '进行 9:16 竖屏重排失败',
    'propose',
  ],
  [
    'propose_auto_edit.silent_pacing',
    '正在安排字幕显示节奏',
    '已排好字幕显示节奏',
    '安排字幕显示节奏失败',
    'propose',
  ],
  [
    'propose_auto_edit.trim_capture_idles',
    '正在裁剪录屏停顿',
    '已裁剪录屏停顿',
    '裁剪录屏停顿失败',
    'propose',
  ],
  ['get_work_outline', '正在查看作品大纲', '已查看作品大纲', '查看作品大纲失败', 'read'],
  [
    'get_work_outline.assets',
    '正在读取作品素材与配音状态',
    '已读取作品素材与配音状态',
    '读取素材清单失败',
    'read',
  ],
  ['inspect_clip.provenance', '正在查看素材出处', '已查看素材出处', '查看素材出处失败', 'search'],
  ['propose_scene.primitive', '正在制作原理画面', '已制作原理画面', '制作原理画面失败', 'propose'],
  [
    'propose_scene.refresh_templates',
    '正在刷新画面模板',
    '已刷新画面模板',
    '刷新画面模板失败',
    'propose',
  ],
  ['propose_narration.text', '正在整理旁白文案', '已整理旁白文案', '整理旁白文案失败', 'propose'],
  ['export.preflight', '正在执行导出预检', '已完成导出预检', '导出预检失败', 'read'],
  ['export.video', '正在渲染并导出 MP4 成片', '已导出 MP4 成片', '导出 MP4 成片失败', 'tool'],
];

export const STATIC_TOOL_LABELS = new Map(
  STATIC_LABEL_ROWS.map(([key, ing, done, err, icon]) => [key, { ing, done, err, icon }]),
);

const SUB_KEY_FIELDS: Record<string, string> = {
  preview: 'mode',
  propose_narration: 'mode',
  request_from_user: 'kind',
  propose_auto_edit: 'kind',
  propose_scene: 'kind',
  export: 'kind',
  add_media: 'source',
};

function isEffectOnlyEdit(args: ToolArgs): boolean {
  const cmds = args?.commands;
  return (
    Array.isArray(cmds) &&
    cmds.length > 0 &&
    cmds.every((cmd) => cmd?.type === 'add_effect' || cmd?.type === 'add_transition')
  );
}

function resolveInspectClipOp(args: ToolArgs): string {
  if (args?.path || args?.includeSource) return 'inspect_clip.source';
  if ((!args?.clipId && !args?.clipIds) || args?.includeProvenance) {
    return 'inspect_clip.provenance';
  }
  return 'inspect_clip';
}

/** 同一工具的不同操作对应不同制作阶段，从真实调用参数选择显示条目。 */
export function directorOperation(name: string, args: ToolArgs): string {
  const subField = SUB_KEY_FIELDS[name];
  if (subField) return name + '.' + String(args?.[subField] ?? '');
  if (name === 'inspect_asset') return args?.frameAtSec ? 'inspect_asset.frames' : name;
  if (name === 'get_work_outline') return args?.includeAssets ? 'get_work_outline.assets' : name;
  if (name === 'inspect_clip') return resolveInspectClipOp(args);
  if (name === 'propose_timeline_edit' && isEffectOnlyEdit(args)) {
    return 'propose_timeline_edit.effect';
  }
  return name;
}

export const GENERIC_TOOL_KINDS: Record<string, { icon: ToolIconCategory; action: string }> = {
  read: { icon: 'read', action: '读取文件' },
  execute: { icon: 'command', action: '执行操作' },
  edit: { icon: 'edit', action: '修改文件' },
  delete: { icon: 'edit', action: '删除文件' },
  move: { icon: 'edit', action: '移动文件' },
  search: { icon: 'search', action: '查找内容' },
};
