import { describe, expect, it } from 'vitest';
import { ModificationCardSchema, VideoToolSchemas, type VideoToolName } from '@linetest/contracts';
import { z } from 'zod';
import {
  buildCompactMcpToolResult,
  formatToolInputError,
  mcpInputSchemaFor,
  restoreExtraToolInputSchema,
} from '../compact-tools.js';

describe('MCP 工具 Schema 瘦身与紧凑回执', () => {
  it('压缩后的 MCP tools/list 输入 Schema 总字符数较原始契约下降至少 75%', () => {
    let rawChars = 0;
    let compactChars = 0;
    for (const rawName of Object.keys(VideoToolSchemas)) {
      const name = rawName as VideoToolName;
      rawChars += JSON.stringify(z.toJSONSchema(VideoToolSchemas[name].input)).length;
      compactChars += JSON.stringify(z.toJSONSchema(mcpInputSchemaFor(name))).length;
    }
    expect(rawChars).toBeGreaterThan(90_000);
    expect(compactChars).toBeLessThan(rawChars * 0.25);
  });

  it('修改卡提案返回仅向模型回传极简回执，不回显全量 commands 与逐词数组', () => {
    const card = ModificationCardSchema.parse({
      cardId: 'card-1',
      status: 'accepted',
      summary: '批量配音并联动主画',
      commands: [
        {
          type: 'add_take',
          clipId: 'voice-1',
          take: {
            id: 'tts-1',
            label: '配音',
            payload: {
              kind: 'narration',
              text: '显存带宽跟不上，算力就得等。',
              words: [
                { id: 'w1', text: '显存', startTick: 0, endTick: 20000 },
                { id: 'w2', text: '带宽', startTick: 20000, endTick: 40000 },
              ],
            },
          },
        },
        {
          type: 'trim_clip',
          clipId: 'main-1',
          range: { startTick: 0, endTick: 180000 },
        },
      ],
      tunableParams: [],
      stagingScenePaths: [],
    });

    const result = buildCompactMcpToolResult({
      card,
      synthesizedClipIds: ['voice-1'],
      durationByClip: { 'voice-1': 180000 },
      visualSynced: true,
    });
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '';
    expect(result.structuredContent).toEqual({
      card: {
        cardId: 'card-1',
        status: 'accepted',
        summary: '批量配音并联动主画',
        commandCount: 2,
        affectedClipIds: ['voice-1', 'main-1'],
      },
      synthesizedClipIds: ['voice-1'],
      durationByClip: { 'voice-1': 180000 },
      visualSynced: true,
    });
    expect(text).not.toContain('"commands"');
    expect(text).not.toContain('"words"');
  });

  it('故事板响应分离图像块与结构化摘要，saveOnly 时不发送图像块', () => {
    const withImage = buildCompactMcpToolResult({
      mode: 'clip',
      aspectRatio: '16:9',
      previewPath: '.linetest/agent-preview/clip-1.jpg',
      frames: [{ frameIndex: 0, timeSec: 0, clipId: 'c1', issues: [] }],
      contactSheet: { mimeType: 'image/jpeg', data: 'QUJD' },
    });
    expect(withImage.content.map((b) => b.type)).toEqual(['image', 'text']);
    expect(withImage.structuredContent).toMatchObject({
      mode: 'clip',
      previewPath: '.linetest/agent-preview/clip-1.jpg',
      contactSheet: true,
    });
    expect(JSON.stringify(withImage.structuredContent)).not.toContain('QUJD');

    const saveOnly = buildCompactMcpToolResult({
      mode: 'range',
      aspectRatio: '16:9',
      previewPath: '.linetest/agent-preview/range-1.jpg',
      frames: [{ frameIndex: 15, timeSec: 0.5, issues: [] }],
    });
    expect(saveOnly.content.map((b) => b.type)).toEqual(['text']);
    expect(saveOnly.structuredContent).not.toHaveProperty('contactSheet');
  });

  it('校验错误给出字段路径与指南主题提示，插件 JSON Schema 可无损恢复', () => {
    const parsed = VideoToolSchemas.propose_primitive_scene.input.safeParse({
      summary: '坏入参',
      clipId: 'c1',
      takeId: 't1',
      label: 'v1',
      scene: { kind: 'primitive_scene', objects: [{ id: 'o1', kind: 'unknown_kind' }] },
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const msg = formatToolInputError('propose_primitive_scene', parsed.error);
      expect(msg).toContain('propose_primitive_scene');
      expect(msg).toContain('get_editing_guide({ topic: "primitives" })');
    }

    const pluginSchema = z.strictObject({
      query: z.string().min(1),
      limit: z.number().int().min(1).max(20).default(10),
    });
    const restored = restoreExtraToolInputSchema(z.toJSONSchema(pluginSchema));
    expect(restored.safeParse({ query: 'galaxy', limit: 5 }).success).toBe(true);
    expect(restored.safeParse({ query: 123 }).success).toBe(false);
    expect(restoreExtraToolInputSchema(null).safeParse({ anything: true }).success).toBe(true);
  });
});
