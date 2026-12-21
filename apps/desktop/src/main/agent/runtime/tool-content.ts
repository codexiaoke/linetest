import { z } from 'zod';
import { BuiltinDirectorToolSchemas, VideoToolSchemas } from '@linetest/contracts';
import type { AgentToolDefinition } from '@linetest/plugin-sdk';
import {
  buildCompactMcpToolResult,
  sanitizeExtraToolOutput,
  splitPluginContactSheet,
} from '../../../acp-bridge/compact-tools.js';
import { buildTimingNote } from '../../../acp-bridge/tool-notes.js';
import {
  extractToolErrorMessage,
  isToolBodyKey,
  outlineReferenceFolder,
  publicToolError,
  publicToolField,
} from '../../../acp-bridge/tool-output.js';
import { richDirectorParameters } from './tool-schema-rich.js';

export type ToolBlock =
  { type: 'text'; text: string } | { type: 'image'; mimeType: string; data: string };
export interface DirectorTool {
  name: string;
  description: string;
  parameters: Record<string, z.JSONType>;
}

/** 递归处理键和字符串值，包括 data、非标准插件字段及嵌在诊断行中间的路径。 */
export function publicText(text: string, key = '') {
  if (isToolBodyKey(key) || !text.trim()) return text;
  const field = publicToolField(key, text);
  if (typeof field === 'string' && field !== text) return field;
  return publicToolError(text) === text ? text : '已隐藏本地路径';
}
function publicValue(
  value: unknown,
  clean: (text: string) => string,
  video?: { referenceFolder: unknown },
  key = '',
): unknown {
  // 插件可以自行命名字段，不能借用核心工具的正文豁免。
  if (typeof value === 'string')
    return publicText(clean(value), !video && isToolBodyKey(key) ? '' : key);
  if (!value || typeof value !== 'object') return value;
  if (value === video?.referenceFolder) return cleanTree(value, clean);
  if (Array.isArray(value)) return value.map((item) => publicValue(item, clean, video, key));
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [publicText(clean(k)), publicValue(v, clean, video, k)]),
  );
}
export function publicFailure(error: unknown, clean: (value: string) => string) {
  return publicToolError(clean(extractToolErrorMessage(error)));
}

const parameters = z.record(z.string(), z.json());
const coreTools: DirectorTool[] = [
  ...Object.entries(VideoToolSchemas).map(([name, tool]) => ({
    name,
    description: tool.description,
    parameters: richDirectorParameters(tool.input),
  })),
  ...Object.entries(BuiltinDirectorToolSchemas).map(([name, tool]) => ({
    name,
    description: tool.description,
    parameters: richDirectorParameters(tool.input),
  })),
];

/** 权限和联网开关只影响执行，不能改变已经发给模型的工具前缀。 */
export function directorTools(
  plugins: readonly AgentToolDefinition[],
  clean: (text: string) => string,
) {
  if (!plugins.length) return coreTools;
  const names = new Set(coreTools.map((tool) => tool.name));
  const tools = [...coreTools];
  for (const plugin of plugins) {
    if (names.has(plugin.name)) throw new Error('导演工具名称冲突');
    names.add(plugin.name);
    tools.push({
      name: plugin.name,
      description: publicText(clean(plugin.description)),
      parameters: parameters.parse(publicValue(richDirectorParameters(plugin.inputSchema), clean)),
    });
  }
  return tools;
}

function cleanTree(value: unknown, clean: (text: string) => string): unknown {
  if (typeof value === 'string') return clean(value);
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => cleanTree(item, clean));
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [clean(k), cleanTree(v, clean)]));
}

/** 远程公开网页正文不含本机路径，只执行密钥脱敏并避免误伤技术文档中的 POSIX/Windows 路径示例。 */
export function compactRemoteContent(value: unknown, clean: (text: string) => string): ToolBlock[] {
  return [
    {
      type: 'text',
      text: JSON.stringify(cleanTree(sanitizeExtraToolOutput(value), clean)) ?? 'null',
    },
  ];
}

/** 核心工具图片与经校验的插件拼图单独转交，插件摘要继续逐字段脱敏。 */
export function compactContent(
  value: unknown,
  clean: (text: string) => string,
  video = false,
  allowPluginImages = true,
): ToolBlock[] {
  if (!video) {
    const { summary, image } = splitPluginContactSheet(value);
    return [
      ...(allowPluginImages && image ? [{ type: 'image' as const, ...image }] : []),
      {
        type: 'text',
        text: JSON.stringify(publicValue(sanitizeExtraToolOutput(summary), clean)) ?? 'null',
      },
    ];
  }
  const data = z.record(z.string(), z.unknown()).parse(value);
  const { content, structuredContent } = buildCompactMcpToolResult(data);
  const images = content.filter((item) => item.type === 'image');
  const text =
    typeof data.markdown === 'string'
      ? publicText(clean(data.markdown), 'markdown')
      : buildTimingNote(data, clean) +
        JSON.stringify(
          publicValue(structuredContent, clean, {
            referenceFolder: outlineReferenceFolder(structuredContent),
          }),
        );
  return [...images, { type: 'text', text }];
}
