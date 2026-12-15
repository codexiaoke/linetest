import { z } from 'zod';
import type {
  PlanEntry,
  SessionConfigOption,
  ToolCallContent,
  ToolCallLocation,
} from '@agentclientprotocol/sdk';
import {
  IMAGE_INPUT_NOTICE,
  VideoToolSchemas,
  type AcpAvailableCommand,
  type AgentPermissionMode,
  type AppConfig,
  type BuiltinDirectorConfig,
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
import type { SessionLog, ToolCallPatch } from '../../domains/work/index.js';
import type { AcpPolicy } from '../../infra/acp-policy.js';
import { builtinModel, type BuiltinCatalog } from '../builtin/builtin-provider-catalog.js';
import { redactBuiltinText } from '../builtin/builtin-director-redaction.js';
import type { ReferenceSource } from '../session/prompt-references.js';
import type { DirectorSkillsLoader } from '../session/skills-loader.js';
import type { AgentResolutionOptions } from './agent-process.js';

export const LINETEST_MCP_SERVER = 'linetest';
export const mcpToolSchema = z.object({ server: z.string(), tool: z.string() });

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
  builtinDirector?: BuiltinDirectorConfig;
  configDir?: string;
  builtinDisclosureAccepted?: () => boolean;
  permissionMode?: () => AgentPermissionMode;
  redactSecrets?: (text: string) => string;
  log: SessionLog;
  referenceSource: () => ReferenceSource;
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

function extractToolContentText(
  content: readonly ToolCallContent[] | null | undefined,
  rawOutput: unknown,
): string | undefined {
  const chunks: string[] = [];
  for (const entry of content ?? []) {
    if (entry.type === 'content' && entry.content.type === 'text') {
      const text = entry.content.text.trim();
      if (text) chunks.push(text);
    } else if (entry.type === 'diff' && 'path' in entry && typeof entry.path === 'string') {
      chunks.push(`修改文件：${entry.path}`);
    }
  }
  return chunks.length > 0 ? chunks.join('\n') : serializeToolValue(rawOutput);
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
  key?: string,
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
  key?: string,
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

/** 内置通道仅放行当前已配置厂商的模型与思考深度，绝不透出跨厂商或订阅模型。 */
export function filterBuiltinConfigs(
  options: readonly SessionConfigOption[],
  cfg: BuiltinDirectorConfig | undefined,
): SessionConfigOption[] {
  const allowedPrefix = cfg
    ? (cfg.provider === 'openai_compatible' ? 'linetest-openai_compatible' : cfg.provider) + '/'
    : undefined;
  const out: SessionConfigOption[] = [];
  for (const item of options) {
    if (item.id === 'thought_level') {
      out.push(item);
      continue;
    }
    if (item.id !== 'model' || item.type !== 'select' || !allowedPrefix) continue;
    const filtered = item.options
      .flatMap((entry) => ('group' in entry ? entry.options : [entry]))
      .filter((opt) => opt.value.startsWith(allowedPrefix))
      .map((opt) => ({
        ...opt,
        name: opt.name.startsWith(allowedPrefix) ? opt.name.slice(allowedPrefix.length) : opt.name,
      }));
    if (filtered.length > 0 && String(item.currentValue).startsWith(allowedPrefix)) {
      out.push({ ...item, options: filtered });
    }
  }
  return out;
}

/** 会话中途可切模型。使用当前模型的随包能力标注，自定义接口只信任用户勾选。 */
export function supportsPromptImages(input: {
  images: boolean;
  resolvedAgentId: string | undefined;
  builtinDirector: BuiltinDirectorConfig | undefined;
  builtinCatalog: BuiltinCatalog | undefined;
  options: readonly SessionConfigOption[];
}): boolean {
  if (!input.images) return false;
  if (input.resolvedAgentId !== 'builtin') return true;
  const config = input.builtinDirector;
  if (!config) return false;
  const selected = input.options.find((item) => item.id === 'model')?.currentValue;
  if (typeof selected === 'string' && config.provider !== 'openai_compatible') {
    return (
      input.builtinCatalog?.providers
        .find((p) => p.id === config.provider)
        ?.models.some((m) => selected === config.provider + '/' + m.id && m.supportsImages) ?? false
    );
  }
  return builtinModel(config, input.builtinCatalog).supportsImages;
}

/** 在模型不支持图像输入时去掉工具返回值中的图片字节，保留原图尺寸、分析、时刻和排版问题。 */
export function stripToolOutputImages(name: VideoToolName, result: unknown): unknown {
  if (name === 'inspect_asset') {
    const { image, contactSheet, sourceFrames, ...summary } =
      VideoToolSchemas.inspect_asset.output.parse(result);
    if (!image && !contactSheet && !sourceFrames) return result;
    const times = sourceFrames?.map(
      ({ requestedSec, ptsSec }) => `请求 ${requestedSec} 秒，实际 ${ptsSec} 秒`,
    );
    return {
      ...summary,
      message: [summary.message, IMAGE_INPUT_NOTICE, times?.join('。')].filter(Boolean).join(' '),
    };
  }
  if (name === 'preview') {
    const preview = VideoToolSchemas.preview.output.parse(result);
    if (!('frames' in preview)) return result;
    const { contactSheet, ...summary } = preview;
    if (!contactSheet && !preview.frames.some((f) => 'image' in f && f.image)) return result;
    return {
      ...summary,
      frames: preview.frames.map((frame) => {
        if (!('image' in frame)) return frame;
        return { frameIndex: frame.frameIndex, issues: frame.issues };
      }),
      imageNotice: IMAGE_INPUT_NOTICE,
    };
  }
  return result;
}
