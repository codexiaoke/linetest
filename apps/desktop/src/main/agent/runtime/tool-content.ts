import { z } from 'zod';
import {
  BatchNarration,
  BuiltinDirectorToolSchemas,
  TICKS_PER_SECOND,
  VideoToolSchemas,
} from '@linetest/contracts';
import type { AgentToolDefinition } from '@linetest/plugin-sdk';
import {
  buildCompactMcpToolResult,
  sanitizeExtraToolOutput,
} from '../../../acp-bridge/compact-tools.js';
import { publicToolError, publicToolField } from '../../../acp-bridge/tool-output.js';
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
  const field = publicToolField(key, text);
  if (typeof field === 'string' && field !== text) return field;
  return publicToolError(new Error(text)) === text ? text : '已隐藏本地路径';
}
function publicValue(value: unknown, clean: (text: string) => string, key = ''): unknown {
  if (typeof value === 'string') return publicText(clean(value), key);
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => publicValue(item, clean, key));
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [publicText(clean(k)), publicValue(v, clean, k)]),
  );
}
export function publicFailure(error: unknown, clean: (value: string) => string) {
  return publicToolError(new Error(clean(error instanceof Error ? error.message : '工具调用失败')));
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

/** 秒数只供导演对照目标，剪辑仍用整数刻度。部分重配的最晚终点不等于整片时长。 */
function timingNote(data: Record<string, unknown>) {
  const seconds = (ticks: number) => (ticks / TICKS_PER_SECOND).toFixed(3);
  if (typeof data.totalDurationTicks === 'number')
    return `全片时长 ${seconds(data.totalDurationTicks)} 秒。\n`;
  if (!data.rangesByClip) return '';
  const ranges = Object.values(
    BatchNarration.output.shape.rangesByClip.parse(data.rangesByClip) ?? {},
  );
  if (!ranges.length) return '';
  const end = ranges.reduce((last, range) => Math.max(last, range.endTick), 0);
  const duration = ranges.reduce((total, range) => total + range.endTick - range.startTick, 0);
  return `本批配音合计 ${seconds(duration)} 秒，最晚结束于 ${seconds(end)} 秒。铺画前核对目标时长，超时请压稿重配，别用 trim_clip 裁掉语音。\n`;
}

/** 仅核心工具经契约识别的独立图片块可以原样转交。其他数据一律先脱敏再序列化。 */
export function compactContent(
  value: unknown,
  clean: (text: string) => string,
  video = false,
): ToolBlock[] {
  if (!video)
    return [
      {
        type: 'text',
        text: JSON.stringify(publicValue(sanitizeExtraToolOutput(value), clean)) ?? 'null',
      },
    ];
  const data = z.record(z.string(), z.unknown()).parse(value);
  const { content, structuredContent } = buildCompactMcpToolResult(data);
  const images = content.filter((item) => item.type === 'image');
  const safe = publicValue(structuredContent, clean);
  const text =
    typeof data.markdown === 'string'
      ? publicText(clean(data.markdown))
      : timingNote(data) + JSON.stringify(safe);
  return [...images, { type: 'text', text }];
}
