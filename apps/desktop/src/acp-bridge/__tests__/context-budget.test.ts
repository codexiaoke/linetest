import {
  SUBAGENT_READ_ONLY_VIDEO_TOOLS,
  VideoToolSchemas,
  type VideoToolName,
} from '@linetest/contracts';
import { expect, it } from 'vitest';
import { mcpInputSchemaFor, readOnlyVideoToolSpec } from '../compact-tools.js';
import { richDirectorParameters } from '../rich-schema.js';
import { z } from 'zod';

it('12 个秒级与编排工具的完整 MCP 清单不超过 32000 字符，保留嵌套字段和枚举', () => {
  const tools = Object.entries(VideoToolSchemas).map(([name, { description }]) => ({
    name,
    description,
    inputSchema: mcpInputSchemaFor(name as VideoToolName),
  }));
  expect(tools).toHaveLength(12);
  const serialized = JSON.stringify(tools);
  console.info('tools/list 字符数', serialized.length);
  expect(serialized.length).toBeLessThanOrEqual(32_000);
  const scene = mcpInputSchemaFor('write_scene');
  expect(scene).toEqual(richDirectorParameters(VideoToolSchemas.write_scene.input));
  expect(scene.properties?.edits).toMatchObject({
    type: 'array',
    description: '改已有画面时只传要换的几处，find 须与当前源码逐字一致且只出现一次。',
    minItems: 1,
    maxItems: 20,
    items: {
      properties: { find: { type: 'string', minLength: 1 }, replace: { type: 'string' } },
      required: ['find', 'replace'],
    },
  });
  expect(serialized).not.toMatch(/"commands"|startTick|durationTicks|\$ref/);
  const ask = mcpInputSchemaFor('ask_user');
  expect(ask.properties?.kind).toMatchObject({ enum: expect.arrayContaining(['confirm']) });
  expect(ask.properties?.purpose).toMatchObject({ enum: ['start', 'polish'] });
  expect(mcpInputSchemaFor('inspect_media').properties?.framesAtSec).toMatchObject({
    description: VideoToolSchemas.inspect_media.input.shape.framesAtSec.description,
  });
  expect(mcpInputSchemaFor('preview_canvas').properties?.rangeSec).toMatchObject({
    type: 'array',
    minItems: 2,
    maxItems: 2,
    items: { type: 'number' },
  });
  expect(mcpInputSchemaFor('preview_canvas').properties?.compareWith).toMatchObject({
    required: ['assetId'],
    properties: {
      region: { type: 'array', minItems: 4, maxItems: 4, items: { type: 'number' } },
      ignoreCamera: { type: 'boolean' },
    },
  });
  const timeline = mcpInputSchemaFor('edit_timeline');
  expect(timeline.properties).toHaveProperty('ops');
  expect(timeline.properties).toHaveProperty('withdrawCardId');
  // 通过检索发现音效，避免在每个转场和混音项里重复携带整库。落点仍列出所有可选值。
  expect(mcpInputSchemaFor('inspect_work').properties?.sfxQuery).toMatchObject({ type: 'string' });
  const edit = JSON.stringify(timeline);
  expect(edit).toContain('作品标题，显示在顶栏和最近作品，也是默认导出文件名。');
  expect(edit).toContain('仅当用户明确要求改名时传 true，其余情况省略。');
  expect(edit).toContain('inspect_work.sfxQuery');
  expect(edit).toContain('"enum":["start","peak"]');
  expect(edit).not.toContain('"paper_flip"');
  const canInsert = (sfxId: string) =>
    VideoToolSchemas.edit_timeline.input.safeParse({
      summary: '环境音效',
      ops: [{ op: 'set_audio', sfx: [{ sfxId, atSec: 1 }] }],
    }).success;
  expect(canInsert('paper_flip')).toBe(true);
  expect(canInsert('stream')).toBe(true);
  expect(canInsert('unknown_sound')).toBe(false);
  expect(JSON.stringify(timeline)).toContain('"transitionIn"');
  expect(timeline.properties?.ops).toHaveProperty(
    'items.anyOf.1.properties.zoom.anyOf.0.anyOf.1.properties.target.anyOf.1.properties.width',
  );
  expect(richDirectorParameters(VideoToolSchemas.edit_timeline.input)).toEqual(timeline);
  expect(richDirectorParameters(z.object({ commands: z.string() })).properties).toHaveProperty(
    'commands',
  );
});

it('只读子智能体工具清单隐藏写入与导入参数，显著压缩首轮工具 Schema 体量', () => {
  const tools = SUBAGENT_READ_ONLY_VIDEO_TOOLS.map((name) => ({
    name,
    ...readOnlyVideoToolSpec(name),
  }));
  const serialized = JSON.stringify(tools);
  expect(serialized.length).toBeLessThan(6_000);

  const media = readOnlyVideoToolSpec('inspect_media');
  const mediaProps = (media.parameters.properties ?? {}) as Record<string, unknown>;
  for (const forbidden of ['importFrom', 'visualNote', 'shotNotes', 'retryAnalysis']) {
    expect(mediaProps).not.toHaveProperty(forbidden);
  }
  expect(mediaProps).toHaveProperty('assetId');
  expect(mediaProps).toHaveProperty('framesAtSec');
  expect(mediaProps).toHaveProperty('query');

  const work = readOnlyVideoToolSpec('inspect_work');
  expect(work.description).not.toContain('importFrom');
  expect(work.description).not.toContain('referenceFolder');

  const preview = readOnlyVideoToolSpec('preview_canvas');
  const previewProps = (preview.parameters.properties ?? {}) as Record<string, unknown>;
  expect(previewProps).toHaveProperty('batch');
  expect(previewProps).toHaveProperty('region');
  expect(previewProps).toHaveProperty('rangeSec');
  expect(previewProps).toHaveProperty('compareWith');
  expect(previewProps).toHaveProperty('motionCheck');
});
