import { VideoToolSchemas, type VideoToolName } from '@linetest/contracts';
import { expect, it } from 'vitest';
import { mcpInputSchemaFor } from '../compact-tools.js';
import { richDirectorParameters } from '../rich-schema.js';
import { z } from 'zod';

it('8 个秒级工具的完整 MCP 清单不超过 28000 字符，保留嵌套字段和枚举', () => {
  const tools = Object.entries(VideoToolSchemas).map(([name, { description }]) => ({
    name,
    description,
    inputSchema: mcpInputSchemaFor(name as VideoToolName),
  }));
  expect(tools).toHaveLength(8);
  const serialized = JSON.stringify(tools);
  console.info('tools/list 字符数', serialized.length);
  expect(serialized.length).toBeLessThanOrEqual(28_000);
  expect(serialized).not.toMatch(/"commands"|startTick|durationTicks|\$ref/);
  expect(mcpInputSchemaFor('inspect_media').properties?.framesAtSec).toMatchObject({
    description: VideoToolSchemas.inspect_media.input.shape.framesAtSec.description,
  });
  expect(mcpInputSchemaFor('preview_canvas').properties?.rangeSec).toMatchObject({
    type: 'array',
    minItems: 2,
    maxItems: 2,
    items: { type: 'number' },
  });
  const timeline = mcpInputSchemaFor('edit_timeline');
  expect(timeline.properties).toHaveProperty('ops');
  expect(timeline.properties).toHaveProperty('withdrawCardId');
  expect(JSON.stringify(timeline)).toContain('"paper_flip"');
  expect(JSON.stringify(timeline)).toContain('"transitionIn"');
  expect(timeline.properties?.ops).toHaveProperty(
    'items.anyOf.1.properties.zoom.anyOf.0.anyOf.1.properties.target.anyOf.1.properties.width',
  );
  expect(richDirectorParameters(VideoToolSchemas.edit_timeline.input)).toEqual(timeline);
  expect(richDirectorParameters(z.object({ commands: z.string() })).properties).toHaveProperty(
    'commands',
  );
});
