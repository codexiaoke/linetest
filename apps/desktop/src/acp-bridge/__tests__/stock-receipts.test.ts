import { expect, it } from 'vitest';
import { toToolCallPatch } from '../../main/agent/acp/acp-stream-utils.js';
import {
  buildCompactMcpToolResult,
  buildPluginMcpToolResult,
  parseVideoToolInput,
} from '../compact-tools.js';

const data = 'QUJD'.repeat(25000);
const items = [{ id: 'page:43', author: 'A', license: 'CC BY 4.0' }];

it.each(['image/jpeg', 'image/png'])(
  '插件拼图 %s 仅留在图片块，MCP 与 ACP 日志保留文字元数据',
  (mimeType) => {
    const contactSheet = { mimeType, data };
    const rawOutput = { items, contactSheet };
    const summary = { items, contactSheet: true };
    const result = buildPluginMcpToolResult(rawOutput);
    expect(result).toEqual({
      structuredContent: summary,
      content: [
        { type: 'image', ...contactSheet },
        { type: 'text', text: JSON.stringify(summary) },
      ],
    });
    expect(buildCompactMcpToolResult(rawOutput)).toEqual(result);
    expect(result.structuredContent).not.toHaveProperty('contactSheet.data');
    const patch = toToolCallPatch({ toolCallId: 'wiki', rawOutput });
    expect(JSON.parse(patch.outputText ?? '')).toEqual(summary);
    expect(patch.outputText).not.toContain('QUJD');
    const text = JSON.stringify(rawOutput);
    expect(toToolCallPatch({ toolCallId: 'wiki', rawOutput: text }).outputText).toBe(
      JSON.stringify(summary),
    );
    expect(
      toToolCallPatch({
        toolCallId: 'wiki',
        content: [{ type: 'content', content: { type: 'text', text } }],
      }).outputText,
    ).toBe(JSON.stringify(summary));
    expect(rawOutput.contactSheet).toEqual(contactSheet);
  },
);

it('插件不能借用核心图片字段绕过二进制清理，嵌套拼图和不支持的格式都不透传', () => {
  const contactSheet = { mimeType: 'image/svg+xml', data };
  const result = buildPluginMcpToolResult({
    contactSheet,
    thumbnail: contactSheet,
    items: [{ contactSheet }],
    bytes: Buffer.alloc(512),
  });
  expect(result.content.map((item) => item.type)).toEqual(['text']);
  expect(JSON.stringify(result)).not.toContain('QUJD');
  expect(JSON.stringify(result)).toContain('binary omitted');
});

it('批次透过桥与主进程的双重规范化后顺序不变，逐张抽离生成图缩略图', () => {
  const importFrom = [
    { source: 'plugin', pluginId: 'wikimedia_commons_media', itemId: 'page:43' },
    { source: 'generate', prompt: '桥' },
  ];
  const input = parseVideoToolInput('inspect_media', { importFrom });
  expect(parseVideoToolInput('inspect_media', input).importFrom).toEqual(importFrom);
  const thumbnail = { mimeType: 'image/png', data };
  const result = buildCompactMcpToolResult({
    items: [{ assetId: 'a' }, { assetId: 'b', thumbnail }, { assetId: 'c', thumbnail }],
  });
  const summary = {
    items: [{ assetId: 'a' }, { assetId: 'b', thumbnail: true }, { assetId: 'c', thumbnail: true }],
  };
  expect(result.structuredContent).toEqual(summary);
  expect(result.content).toEqual([
    { type: 'image', ...thumbnail },
    { type: 'image', ...thumbnail },
    { type: 'text', text: JSON.stringify(summary) },
  ]);
});
