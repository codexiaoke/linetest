import type { Tool } from '@modelcontextprotocol/server';
import {
  VideoToolSchemas,
  type SubagentReadOnlyVideoToolName,
  type VideoToolInput,
  type VideoToolName,
} from '@linetest/contracts';
import { z } from 'zod';
import { richDirectorParameters } from './rich-schema.js';
import { normalizeVideoToolInput } from './tool-normalize.js';

/** 内置导演与外部 MCP 走同一投影，底层 commands 仅参与宿主校验。 */
export function mcpInputSchemaFor(name: VideoToolName): Tool['inputSchema'] {
  return richDirectorParameters(VideoToolSchemas[name].input) as Tool['inputSchema'];
}

const READ_ONLY_TOOL_DESCRIPTIONS: Partial<Record<SubagentReadOnlyVideoToolName, string>> = {
  inspect_work:
    '只读查当前作品：{} 取大纲、片段与素材清单；clipId/clipIds 查片段详情，path 读源码，bgmClipId 查拍点，skill/skills 读导演技能，sfxQuery/templateQuery 查音效和模板。',
  inspect_media:
    '只读查素材：assetId 查分析、台词与抽原片帧；folderId + relativePath 读授权文稿或图片；query 搜台词和场记。',
};

const readOnlyInspectMediaInput = z
  .object(VideoToolSchemas.inspect_media.input.shape)
  .omit({ importFrom: true, visualNote: true, shotNotes: true, retryAnalysis: true });

/** 子智能体只读工具清单隐藏被禁用的写入与导入字段，减少首轮 Schema 噪声，运行时仍由只读门禁兜底。 */
export function readOnlyVideoToolSpec(name: SubagentReadOnlyVideoToolName): {
  description: string;
  parameters: ReturnType<typeof richDirectorParameters>;
} {
  return {
    description: READ_ONLY_TOOL_DESCRIPTIONS[name] ?? VideoToolSchemas[name].description,
    parameters:
      name === 'inspect_media'
        ? richDirectorParameters(readOnlyInspectMediaInput)
        : richDirectorParameters(VideoToolSchemas[name].input),
  };
}

const TOOL_FIX_HINTS: Record<VideoToolName, string> = {
  inspect_work: '{"clipId":"intro","includeSource":true}',
  inspect_media: '{"assetId":"a1","framesAtSec":[0,2.5]}',
  write_scene: '{"templateId":"canvas_chapter_title","atSec":0,"durationSec":4}',
  edit_timeline: '{"ops":[{"op":"place_media","assetId":"a1","inSec":1,"outSec":3,"atSec":0}]}',
  speak_narration: '{"items":[{"text":"开场白","atSec":0}]}',
  preview_canvas: '{"rangeSec":[0,3.5],"video":true}',
  ask_user: '{"kind":"pick_files","reason":"请选择原片"}',
  export_work: '{"kind":"cover","atSec":2.5,"title":"片头"}',
  orchestrator_capabilities: '{"search":"deepseek"}',
  delegate_task:
    '{"target":"builtin:account/model","task":"请检查当前作品并给出修改建议","mode":"wait"}',
  task_status: '{"taskId":"task-id"}',
  task_cancel: '{"taskId":"task-id"}',
};

function formatSchemaIssue(issue: z.ZodIssue): string {
  const path = issue.path.join('.').replace(/\.(\d+)(?=\.|$)/gu, '[$1]');
  if (issue.code === 'invalid_union' && 'options' in issue && Array.isArray(issue.options)) {
    return path + ' 请从以下值中选择：' + issue.options.join('、');
  }
  // 正则表达式中的斜线会被宿主路径脱敏器识别为本地路径，改用可读的格式提示。
  if (
    issue.code === 'invalid_format' &&
    issue.format === 'regex' &&
    issue.pattern === /\S/.toString()
  )
    return path + '：标识不能为空白';
  return path ? path + '：' + issue.message : issue.message;
}

/** 模型可直接用错误路径定位操作，并按当前工具的秒级示例修正。 */
export function formatToolInputError(name: VideoToolName, error: z.ZodError): string {
  const details = error.issues
    .filter(
      (issue, index) =>
        index < 6 || (name === 'edit_timeline' && issue.code === 'unrecognized_keys'),
    )
    .map(formatSchemaIssue)
    .join('；');
  return `工具 ${name} 参数校验失败：${details}（示例：${TOOL_FIX_HINTS[name]}）`;
}

/** 桥接端和宿主分别校验完整输入契约，并给出相同的中文纠错说明。 */
export function parseVideoToolInput<Name extends VideoToolName>(name: Name, input: unknown) {
  const checked = VideoToolSchemas[name].input.safeParse(normalizeVideoToolInput(name, input), {
    error: z.locales.zhCN().localeError,
  });
  if (!checked.success) throw new Error(formatToolInputError(name, checked.error));
  return checked.data as VideoToolInput<Name>;
}

function isSerializedByteMap(record: Record<string, unknown>): number | undefined {
  const keys = Object.keys(record);
  if (keys.length < 64) return undefined;
  // 采样校验前 16 个与末尾键，识别 JSON.stringify(Uint8Array) 产生的 {"0":137,"1":80,...} 巨型字节表。
  const sampleCount = Math.min(16, keys.length);
  for (let i = 0; i < sampleCount; i++) {
    const val = record[String(i)];
    if (typeof val !== 'number' || !Number.isInteger(val) || val < 0 || val > 255) return undefined;
  }
  const lastVal = record[String(keys.length - 1)];
  if (typeof lastVal !== 'number' || !Number.isInteger(lastVal) || lastVal < 0 || lastVal > 255) {
    return undefined;
  }
  return keys.length;
}

function isBase64Blob(value: string): boolean {
  return (
    value.length > 4096 &&
    (/^(?:data:[^;]+;base64,)?[A-Za-z0-9+/=\s]+$/.test(value.slice(0, 256)) ||
      value.startsWith('data:image/'))
  );
}

function isByteArray(value: unknown[]): boolean {
  return (
    value.length >= 64 &&
    value
      .slice(0, 16)
      .every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 255)
  );
}

function sanitizeRecordOutput(record: Record<string, unknown>, depth: number): unknown {
  if (record.type === 'Buffer' && Array.isArray(record.data)) {
    return `[binary omitted: ${record.data.length} bytes]`;
  }
  const byteMapLength = isSerializedByteMap(record);
  if (byteMapLength !== undefined) return `[binary omitted: ${byteMapLength} bytes]`;
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    cleaned[k] = sanitizeExtraToolOutput(v, depth + 1);
  }
  return cleaned;
}

/** 清理第三方插件工具返回中的原始二进制字节或超长 Base64 载荷，防止撑爆模型上下文。 */
export function sanitizeExtraToolOutput(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return isBase64Blob(value) ? `[base64 omitted: ${value.length} chars]` : value;
  }
  if (value instanceof Uint8Array || ArrayBuffer.isView(value)) {
    return `[binary omitted: ${value.byteLength} bytes]`;
  }
  if (Array.isArray(value)) {
    return isByteArray(value)
      ? `[binary omitted: ${value.length} bytes]`
      : value.map((item) => sanitizeExtraToolOutput(item, depth + 1));
  }
  if (typeof value === 'object') {
    return sanitizeRecordOutput(value as Record<string, unknown>, depth);
  }
  return value;
}

/** 安全地从 JSON Schema 恢复插件工具输入 Schema，异常时降级为通用对象而不阻塞会话启动。 */
export function restoreExtraToolInputSchema(inputJsonSchema: unknown): z.ZodType {
  if (inputJsonSchema && typeof inputJsonSchema === 'object' && !Array.isArray(inputJsonSchema)) {
    try {
      return z.fromJSONSchema(inputJsonSchema as Parameters<typeof z.fromJSONSchema>[0]);
    } catch {
      // 第三方插件 Schema 含非标准关键字时平滑降级。
    }
  }
  return z.record(z.string(), z.unknown());
}
