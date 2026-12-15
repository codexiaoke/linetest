import { VideoToolSchemas, type VideoToolName } from '@linetest/contracts';
import { expect, it } from 'vitest';

import { mcpInputSchemaFor } from '../compact-tools.js';
import { builtInDirectorSkills } from '../../main/agent/session/skills-loader.js';

it('18 个核心工具实际注册的名称、说明和 JSON Schema 总计不超过 15000 字符', () => {
  const tools = Object.entries(VideoToolSchemas).map(([name, { description }]) => ({
    name,
    description,
    inputSchema: mcpInputSchemaFor(name as VideoToolName),
  }));
  expect(tools).toHaveLength(18);
  expect(mcpInputSchemaFor('inspect_asset').properties?.frameAtSec).toMatchObject({
    description: VideoToolSchemas.inspect_asset.input.shape.frameAtSec.description,
  });
  const sizes = tools.map(({ name, description, inputSchema }) => ({
    name,
    chars: name.length + description.length + JSON.stringify(inputSchema).length,
  }));
  const total = sizes.reduce((sum, t) => sum + t.chars, 0);
  expect(total).toBeLessThanOrEqual(15000);
  const skills = builtInDirectorSkills();
  console.info(
    JSON.stringify({
      // bb5e0f0 的 tools/list 和无用户覆盖时的启动文本，使用同一字符口径。
      before: {
        revision: 'bb5e0f0',
        total: 25145,
        externalFirstTurn: 1163,
        approval: 63,
        auto: 122,
        system: 0,
      },
      tools: sizes,
      total,
      serialized: JSON.stringify(tools).length,
      externalFirstTurn: skills.prompt('first-turn').length,
      approval: skills.prompt('permission-approval').length,
      auto: skills.prompt('permission-auto').length,
      system: skills.prompt('system').length,
    }),
  );
});
