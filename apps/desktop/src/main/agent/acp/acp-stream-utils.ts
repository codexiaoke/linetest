import type {
  ContentBlock,
  PlanEntry,
  ToolCallContent,
  ToolCallLocation,
} from '@agentclientprotocol/sdk';
import {
  IMAGE_INPUT_NOTICE,
  VideoToolSchemas,
  type AcpAvailableCommand,
  type AgentPermissionMode,
  type CreativeGuide,
  type AppConfig,
  type CanvasSelectionContext,
  type PlanItem,
  type PreferredAgent,
  type PromptAttachment,
  type PromptReference,
  type SessionConfigItem,
  type ToolCallItem,
  type VideoToolName,
  type VoiceNoteTarget,
} from '@linetest/contracts';
import type { AgentToolDefinition } from '@linetest/plugin-sdk';
import { splitPluginContactSheet } from '../../../acp-bridge/compact-tools.js';
import type { SessionLog, ToolCallPatch } from '../../domains/work/index.js';
import type { AcpPolicy } from '../../infra/acp-policy.js';
import { redactBuiltinText, type TextRedaction } from '../builtin/engine/redaction.js';
import type { ReferenceSource } from '../session/prompt-references.js';
import type { DirectorSkillsLoader } from '../session/skills-loader.js';
import type { AgentResolutionOptions } from './agent-process.js';

export const LINETEST_MCP_SERVER = 'linetest';

/** 单轮对话附加选项，与 workbench 层约定签名严格对齐。 */
export interface AcpPromptOptions {
  selection?: CanvasSelectionContext | undefined;
  references?: PromptReference[] | undefined;
  voiceNote?: VoiceNoteTarget | undefined;
  skills?: string[] | undefined;
  attachments?: PromptAttachment[] | undefined;
}

export interface AcpHostOptions {
  directory: string;
  preferredAgent: AppConfig['preferredAgent'];
  /** 可选覆盖内置与私有托管适配器查找目录（便于按配置目录隔离测试）。 */
  agentResolution?: AgentResolutionOptions;
  permissionMode?: () => AgentPermissionMode;
  redactSecrets?: (text: string) => string;
  log: SessionLog;
  referenceSource: () => ReferenceSource;
  creativeGuide?(): CreativeGuide | undefined;
  policy: AcpPolicy;
  bridgeEntry?: string;
  cachedConfigs?: (agent: PreferredAgent) => readonly SessionConfigItem[] | undefined;
  onConfigs?: (agent: PreferredAgent, options: SessionConfigItem[]) => void;
  pluginTools?: () => readonly AgentToolDefinition[];
  /** 提供内置会话系统提示、外部会话首轮说明与权限提示。 */
  skills?: Pick<DirectorSkillsLoader, 'prompt'> &
    Partial<Pick<DirectorSkillsLoader, 'readSkill' | 'getState'>>;
  tool: (name: VideoToolName, input: unknown, signal: AbortSignal) => Promise<unknown>;
  staged: (path: string, selection: CanvasSelectionContext | undefined) => void;
}

/** 展开 ACP JSON-RPC RequestError 中的服务端详情，避免界面仅显示笼统的 Internal error。 */
export function formatAcpError(error: unknown, fallback: string): Error {
  if (!(error instanceof Error)) return new Error(fallback);
  if ('data' in error && error.data !== undefined && error.data !== null) {
    const detail = typeof error.data === 'string' ? error.data : JSON.stringify(error.data);
    if (detail && !error.message.includes(detail)) return new Error(`${error.message}: ${detail}`);
  }
  return error;
}

function normalizeToolStatus(raw: unknown): ToolCallItem['status'] | undefined {
  switch (raw) {
    case 'pending':
      return 'pending';
    case 'in_progress':
    case 'inProgress':
      return 'in_progress';
    case 'completed':
      return 'completed';
    case 'failed':
    case 'cancelled':
      return 'failed';
    default:
      return undefined;
  }
}

function isMediaBase64Field(owner: unknown, key: string, item: unknown): string | undefined {
  if (key !== 'data' || typeof item !== 'string' || item.length <= 512) return undefined;
  if (!owner || typeof owner !== 'object' || !('mimeType' in owner)) return undefined;
  const mime = (owner as { mimeType?: unknown }).mimeType;
  return typeof mime === 'string' && /^(image|audio)\//i.test(mime) ? mime : undefined;
}

function serializeToolValue(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }
  try {
    // 过滤工具返回对象中的大体积 Base64 图像/音频字段，防止界面日志被截断为无效乱码。
    const json = JSON.stringify(
      value,
      function (key, item: unknown) {
        const mime = isMediaBase64Field(this, key, item);
        if (mime && typeof item === 'string') {
          return `[已省略 ${mime} 图像/音频数据，约 ${Math.round((item.length * 3) / 4 / 1024)} KB]`;
        }
        return item;
      },
      2,
    );
    return json && json !== '{}' && json !== '[]' ? json : undefined;
  } catch {
    return undefined;
  }
}

/** 部分适配器把工具原始 JSON 重新包装成文本块，仍须剔除顶层图片。 */
function toolOutputText(text: string) {
  if (!text.startsWith('{') || !text.includes('"contactSheet"')) return text;
  try {
    const { summary, image } = splitPluginContactSheet(JSON.parse(text));
    return image ? JSON.stringify(summary) : text;
  } catch {
    return text;
  }
}

// 只让文件地址和普通网页链接进入可点击区域，二进制 data URI 不进快照和对话历史。
function resourceLabel(label: string, uri?: string | null) {
  const name = label
    .trim()
    .slice(0, 512)
    .replace(/[\r\n[\]\\]/g, ' ');
  const path = uri?.trim();
  if (!path || path.length > 4096 || !/^(?:https?:\/\/|file:\/\/\/|\/|[a-z]:[\\/])/i.test(path))
    return name;
  if (/[\r\n<>]/.test(path)) return name;
  return '[' + name + '](<' + path + '>)';
}

/** 非文本块独占一段，防止和前后增量拼成同一个链接。历史只保留可读内容和安全引用。 */
export function displayAcpContent(block: ContentBlock): string {
  switch (block.type) {
    case 'text':
      return block.text;
    case 'resource_link': {
      const link = resourceLabel(block.title || block.name || '资源', block.uri);
      return block.description ? link + ' · ' + block.description.slice(0, 2048) : link;
    }
    case 'resource':
      if ('text' in block.resource) {
        const text = block.resource.text;
        return text.length > 65536
          ? text.slice(0, 65536) + '\n（仅显示资源前 65536 个字符）'
          : text || '空文本资源';
      }
      return resourceLabel(
        '附件（' + (block.resource.mimeType || '二进制文件') + '）',
        block.resource.uri,
      );
    case 'image':
      return resourceLabel('图片（' + block.mimeType + '）', block.uri);
    case 'audio':
      return resourceLabel('音频（' + block.mimeType + '，无可播放地址）');
    default:
      return '暂不支持显示此类内容';
  }
}

function extractToolContentText(
  content: readonly ToolCallContent[] | null | undefined,
  rawOutput: unknown,
): string | undefined {
  const chunks: string[] = [];
  for (const entry of content ?? []) {
    if (entry.type === 'content') {
      const text = displayAcpContent(entry.content).trim();
      if (text) chunks.push(toolOutputText(text));
    } else if (entry.type === 'diff' && 'path' in entry && typeof entry.path === 'string') {
      chunks.push(`修改文件：${entry.path}`);
    }
  }
  // 只记录可读摘要。原始图片由 MCP 的独立图片块传给模型，绝不写入日志。
  if (chunks.length) return chunks.join('\n');
  if (typeof rawOutput === 'string') return toolOutputText(rawOutput.trim()) || undefined;
  return serializeToolValue(splitPluginContactSheet(rawOutput).summary);
}

function extractToolLocations(
  locations: readonly ToolCallLocation[] | null | undefined,
  rawInput: unknown,
): string[] | undefined {
  const paths = new Set<string>();
  for (const loc of locations ?? []) {
    const p = loc.path.trim();
    if (p) paths.add(p);
  }
  if (rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)) {
    const rec = rawInput as Record<string, unknown>;
    for (const key of ['path', 'filePath', 'file_path']) {
      const v = rec[key];
      if (typeof v === 'string' && v.trim()) paths.add(v.trim());
    }
  }
  return paths.size > 0 ? [...paths] : undefined;
}

export function toToolCallPatch(
  update: {
    toolCallId: string;
    title?: string | null | undefined;
    name?: string | null | undefined;
    kind?: string | null | undefined;
    status?: string | null | undefined;
    rawInput?: unknown;
    rawOutput?: unknown;
    content?: readonly ToolCallContent[] | null | undefined;
    locations?: readonly ToolCallLocation[] | null | undefined;
  },
  key?: TextRedaction,
): ToolCallPatch {
  const trimText = (val: string | null | undefined) =>
    typeof val === 'string' && val.trim() ? val.trim() : undefined;
  const title = trimText(update.title);
  const name = trimText(update.name);
  const toolKind = trimText(update.kind);
  const status = normalizeToolStatus(update.status);
  const inputText = serializeToolValue(update.rawInput);
  const outputText = extractToolContentText(update.content, update.rawOutput);
  const locations = extractToolLocations(update.locations, update.rawInput);
  return {
    toolCallId: redactBuiltinText(update.toolCallId, key),
    ...(title ? { title: redactBuiltinText(title, key) } : {}),
    ...(name ? { name: redactBuiltinText(name, key) } : {}),
    ...(toolKind ? { toolKind: redactBuiltinText(toolKind, key) } : {}),
    ...(status ? { status } : {}),
    ...(inputText ? { inputText: redactBuiltinText(inputText, key) } : {}),
    ...(outputText ? { outputText: redactBuiltinText(outputText, key) } : {}),
    ...(locations ? { locations: locations.map((path) => redactBuiltinText(path, key)) } : {}),
  };
}

export function normalizePlanEntries(
  entries: readonly PlanEntry[],
  key?: TextRedaction,
): PlanItem['entries'] {
  const out: PlanItem['entries'] = [];
  for (const entry of entries) {
    const content = entry.content.trim();
    if (!content) continue;
    const status: PlanItem['entries'][number]['status'] =
      entry.status === 'completed'
        ? 'completed'
        : entry.status === 'in_progress'
          ? 'in_progress'
          : 'pending';
    out.push({ content: redactBuiltinText(content, key), status });
  }
  return out;
}

export function normalizeAvailableCommands(
  raw: readonly { name: string; description?: string; input?: { hint?: string } | null }[],
): AcpAvailableCommand[] {
  const seen = new Set<string>();
  const out: AcpAvailableCommand[] = [];
  for (const item of raw) {
    const name = item.name?.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const hint = item.input?.hint?.trim();
    out.push({
      name,
      description: item.description?.trim() ?? '',
      ...(hint ? { inputHint: hint } : {}),
    });
  }
  return out;
}

/** 在模型不支持图像输入时去掉工具返回值中的图片字节，保留原图尺寸、分析、时刻和排版问题。 */
export function stripToolOutputImages(name: VideoToolName, result: unknown): unknown {
  if (name === 'inspect_media') {
    const media = VideoToolSchemas.inspect_media.output.parse(result);
    if ('items' in media) {
      for (const item of media.items) delete item.thumbnail;
      return media;
    }
    if ('thumbnail' in media) {
      delete media.thumbnail;
      return media;
    }
    if (!('analysis' in media)) return media;
    const { image, contactSheet, sourceFrames, ...summary } = media;
    if (!image && !contactSheet && !sourceFrames) return result;
    const times = sourceFrames?.map(
      ({ requestedSec, ptsSec }) => `请求 ${requestedSec} 秒，实际 ${ptsSec} 秒`,
    );
    return {
      ...summary,
      message: [summary.message, IMAGE_INPUT_NOTICE, times?.join('。')].filter(Boolean).join(' '),
    };
  }
  return name === 'preview_canvas' ? withoutPreviewImages(result) : result;
}

function withoutPreviewImages(result: unknown) {
  const preview = VideoToolSchemas.preview_canvas.output.parse(result);
  if (!('frames' in preview)) return result;
  const { contactSheet, sheets, ...summary } = preview;
  delete summary.motionTrace;
  if (!contactSheet && !sheets && !preview.frames.some((f) => 'image' in f && f.image))
    return result;
  return {
    ...summary,
    ...(sheets && { sheets: sheets.map(({ frameCount, region }) => ({ frameCount, region })) }),
    frames: preview.frames.map((frame) => {
      const meta = { ...frame };
      delete meta.image;
      return meta;
    }),
    imageNotice: IMAGE_INPUT_NOTICE,
  };
}
