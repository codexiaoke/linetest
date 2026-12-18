import { describe, expect, it } from 'vitest';
import { ModificationCardSchema, VideoToolSchemas, type VideoToolName } from '@linetest/contracts';
import { z } from 'zod';
import { normalizeVideoToolInput } from '../tool-normalize.js';
import { buildQualityNote, buildTimingNote } from '../tool-notes.js';
import {
  buildCompactMcpToolResult,
  formatToolInputError,
  mcpInputSchemaFor,
  parseVideoToolInput,
  restoreExtraToolInputSchema,
  sanitizeExtraToolOutput,
} from '../compact-tools.js';

describe('MCP 工具 Schema 瘦身与紧凑回执', () => {
  it('统一后的完整嵌套 MCP tools/list 输入 Schema 仍较原始 Zod 契约下降至少 65%', () => {
    let rawChars = 0;
    let compactChars = 0;
    for (const rawName of Object.keys(VideoToolSchemas)) {
      const name = rawName as VideoToolName;
      rawChars += JSON.stringify(z.toJSONSchema(VideoToolSchemas[name].input)).length;
      compactChars += JSON.stringify(mcpInputSchemaFor(name)).length;
    }
    expect(rawChars).toBeGreaterThan(90_000);
    expect(compactChars).toBeLessThan(rawChars * 0.35);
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
      clipIds: ['voice-1'],
      durationSecByClip: { 'voice-1': 3 },
      visualSynced: true,
    });
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '';
    expect(result.structuredContent).toEqual({
      card: {
        cardId: 'card-1',
        shortId: '#card-1',
        status: 'accepted',
        summary: '批量配音并联动主画',
        commandCount: 2,
        affectedClipIds: ['voice-1', 'main-1'],
      },
      synthesizedClipIds: ['voice-1'],
      clipIds: ['voice-1'],
      durationSecByClip: { 'voice-1': 3 },
      visualSynced: true,
    });
    expect(text).not.toContain('"commands"');
    expect(text).not.toContain('"words"');

    const partial = buildCompactMcpToolResult({
      card,
      synthesizedClipIds: ['voice-1'],
      clipIds: ['voice-1'],
      durationSecByClip: { 'voice-1': 3 },
      visualSynced: true,
      failedClips: [{ clipId: 'voice-2', reason: '单句配音超时（超过 120 秒无响应）' }],
      message: '已完成 1 句，失败 1 句：voice-2（单句配音超时（超过 120 秒无响应））',
    });
    const partialText = partial.content[0]?.type === 'text' ? partial.content[0].text : '';
    expect(partialText.startsWith('已完成 1 句，失败 1 句：voice-2')).toBe(true);
    expect(partial.structuredContent).toMatchObject({
      synthesizedClipIds: ['voice-1'],
      failedClips: [{ clipId: 'voice-2', reason: '单句配音超时（超过 120 秒无响应）' }],
    });

    const clamped = buildCompactMcpToolResult({
      card,
      synthesizedClipIds: ['voice-1'],
      clipIds: ['voice-1'],
      durationSecByClip: { 'voice-1': 3 },
      visualSynced: true,
      clampedMainClips: [
        {
          clipId: 'main-1',
          requestedTicks: 268800,
          appliedTicks: 104400,
          unappliedSeconds: 2.74,
          reason: '保护原语动画最晚动作时刻（6.69s）',
        },
      ],
      message: '有 1 个主画受最小时长安全边界钳位',
    });
    const clampedText = clamped.content[0]?.type === 'text' ? clamped.content[0].text : '';
    expect(clampedText.startsWith('有 1 个主画受最小时长安全边界钳位\n')).toBe(true);
    expect(clamped.structuredContent).toMatchObject({
      clampedMainClips: [{ clipId: 'main-1', unappliedSeconds: 2.74 }],
    });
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
      templateNotice: '2 个模板可刷新',
    });
    expect(saveOnly.content.map((b) => b.type)).toEqual(['text']);
    expect(saveOnly.structuredContent).not.toHaveProperty('contactSheet');
    expect(saveOnly.structuredContent).toMatchObject({ templateNotice: '2 个模板可刷新' });
  });

  it('校验错误给出字段路径与指南主题提示，插件 JSON Schema 可无损恢复', () => {
    const parsed = VideoToolSchemas.edit_timeline.input.safeParse({
      ops: [{ op: 'place_media', assetId: 'a', atSec: -1 }],
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const msg = formatToolInputError('edit_timeline', parsed.error);
      expect(msg).toContain('edit_timeline 参数校验失败');
      expect(msg).toContain('ops.0.atSec');
      expect(msg).toContain('示例');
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

  it('导入素材回执只在图片块中传送缩略图', () => {
    const result = buildCompactMcpToolResult({
      assetId: 'asset-img-1',
      path: 'assets/generated/abc.png',
      deduplicated: false,
      thumbnail: { mimeType: 'image/jpeg', data: 'dGh1bWI=' },
    });

    expect(result.content.map((b) => b.type)).toEqual(['image', 'text']);
    expect(result.structuredContent).toEqual({
      assetId: 'asset-img-1',
      path: 'assets/generated/abc.png',
      deduplicated: false,
      thumbnail: true,
    });
    expect(JSON.stringify(result.structuredContent)).not.toContain('dGh1bWI=');
    expect(JSON.stringify(result.structuredContent)).not.toContain('"commands"');
  });

  it('sanitizeExtraToolOutput 阻断插件返回的原始 Uint8Array/Buffer 字节表与巨型 Base64', () => {
    const serializedUint8 = JSON.parse(JSON.stringify(new Uint8Array(128).fill(42))) as Record<
      string,
      unknown
    >;
    const sanitized = sanitizeExtraToolOutput({
      filename: 'generated.png',
      rawBytes: new Uint8Array(256),
      nodeBufferJson: { type: 'Buffer', data: Array.from({ length: 100 }, () => 12) },
      uint8OverJson: serializedUint8,
      hugeB64: 'A'.repeat(5000),
      normalList: [{ id: 'image:1', title: 'Server rack' }],
    }) as Record<string, unknown>;

    expect(sanitized.filename).toBe('generated.png');
    expect(sanitized.rawBytes).toBe('[binary omitted: 256 bytes]');
    expect(sanitized.nodeBufferJson).toBe('[binary omitted: 100 bytes]');
    expect(sanitized.uint8OverJson).toBe('[binary omitted: 128 bytes]');
    expect(sanitized.hugeB64).toBe('[base64 omitted: 5000 chars]');
    expect(sanitized.normalList).toEqual([{ id: 'image:1', title: 'Server rack' }]);
  });

  it('修改卡回执携带与界面一致的 #8位短ID 及取代关系，精简 MCP Schema 暴露 supersedesCardId', () => {
    const replacement = ModificationCardSchema.parse({
      cardId: 'b84caf67-1111-4000-8000-000000000002',
      status: 'pending',
      summary: '修正版字幕位置',
      supersedesCardId: '84152d98-1111-4000-8000-000000000001',
      commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
      tunableParams: [],
      stagingScenePaths: [],
    });
    const receipt = buildCompactMcpToolResult({ card: replacement });
    expect(receipt.structuredContent).toEqual({
      card: {
        cardId: 'b84caf67-1111-4000-8000-000000000002',
        shortId: '#b84caf67',
        status: 'pending',
        summary: '修正版字幕位置',
        commandCount: 1,
        affectedClipIds: [],
        supersedesCardId: '84152d98-1111-4000-8000-000000000001',
        supersedesShortId: '#84152d98',
      },
    });

    for (const toolName of ['edit_timeline', 'write_scene', 'speak_narration'] as const) {
      const schema = mcpInputSchemaFor(toolName) as {
        properties?: Record<string, unknown>;
      };
      expect(schema.properties).toHaveProperty('supersedesCardId');
    }
    const withdrawSchema = mcpInputSchemaFor('edit_timeline') as {
      properties?: Record<string, unknown>;
    };
    expect(withdrawSchema.properties).toHaveProperty('withdrawCardId');
    expect(withdrawSchema.properties).toHaveProperty('reason');
  });
});

it('精简回执合并改值影响的片段并与直接操作去重', () => {
  const card = ModificationCardSchema.parse({
    cardId: 'change',
    status: 'pending',
    summary: '调价',
    commands: [
      { type: 'set_variable', variable: { id: 'price', label: '售价', value: 99 } },
      { type: 'trim_clip', clipId: 'tag', range: { startTick: 0, endTick: 60000 } },
    ],
    commandContext: [
      {
        commandIndex: 0,
        affectedClips: [
          { id: 'tag', title: '价签', locked: false },
          { id: 'spec', title: '参数', locked: false },
        ],
      },
    ],
    tunableParams: [],
    stagingScenePaths: [],
  });
  expect(buildCompactMcpToolResult({ card }).structuredContent).toMatchObject({
    card: { affectedClipIds: ['tag', 'spec'] },
  });
});

it('可看图时拼图和逐帧图的 MCP 回包保持原字节和字段顺序', () => {
  const image = { mimeType: 'image/jpeg', data: 'AQID' };
  const frames = [{ frameIndex: 3, timeSec: 0.1, issues: [] }];
  for (const sheet of [true, false]) {
    const parsed = sheet ? { frames, contactSheet: image } : { frames: [{ ...frames[0], image }] };
    const structuredContent = sheet ? { frames, contactSheet: true } : { frames };
    expect(JSON.stringify(buildCompactMcpToolResult(parsed))).toBe(
      JSON.stringify({
        structuredContent,
        content: [
          { type: 'image', ...image },
          { type: 'text', text: JSON.stringify(structuredContent) },
        ],
      }),
    );
  }
});

it('视频原声简写仅用于放置素材，桥和宿主重复解析保持正式布尔值', () => {
  const media = { op: 'place_media', assetId: 'v' };
  const result = parseVideoToolInput('edit_timeline', {
    ops: [
      { ...media, startSec: 1, sync_voice: true, enhance_voice: true },
      { ...media, extractVoice: true, enhanceAudio: true, enhanceVoice: false },
      { ...media, detachAudio: true, syncVoice: false, denoiseVoice: true },
      { op: 'update_clip', clipId: 'c', sync_voice: true, enhanceVoice: true },
    ],
  });
  expect(result.ops).toEqual([
    { ...media, track: 'main', atSec: 1, syncVoice: true, enhanceVoice: true },
    { ...media, track: 'main', syncVoice: true, enhanceVoice: false },
    { ...media, track: 'main', syncVoice: false, enhanceVoice: true },
    { op: 'update_clip', clipId: 'c' },
  ]);
  expect(parseVideoToolInput('edit_timeline', result)).toEqual(result);
  expect(() =>
    parseVideoToolInput('edit_timeline', { ...media, syncVoice: 'true', sync_voice: true }),
  ).toThrow(/syncVoice/);
});

it('素材、画面与时间轴的秒数别名在重复校验时不改变，非法值不被覆盖', () => {
  const media = { assetId: 'a', framesAtSec: [1.25] };
  expect(parseVideoToolInput('inspect_media', { assetId: 'a', frameAtSec: 1.25 })).toMatchObject(
    media,
  );
  expect(parseVideoToolInput('inspect_media', { assetId: 'a', frameAtSec: [1.25] })).toMatchObject(
    media,
  );
  expect(
    parseVideoToolInput('write_scene', { startSec: 0.2, code: 'render', durationSec: 2 }),
  ).toEqual({ atSec: 0.2, code: 'render', clickSound: true, runtime: 'html', durationSec: 2 });
  const ops = [
    { op: 'place_media', assetId: 'a', startSec: 0.5 },
    { op: 'split_clip', clipId: 'b', startSec: 1 },
    {
      op: 'set_audio',
      bgm: { assetId: 'song', startSec: 1 },
      sfx: [{ sfxId: 'paper_flip', startSec: 1.25 }],
    },
  ];
  const result = parseVideoToolInput('edit_timeline', { ops });
  expect(result).toEqual({
    ops: [
      { op: 'place_media', assetId: 'a', atSec: 0.5, track: 'main' },
      { op: 'split_clip', clipId: 'b', atSec: 1 },
      {
        op: 'set_audio',
        bgm: { assetId: 'song', startSec: 1 },
        sfx: [{ sfxId: 'paper_flip', atSec: 1.25 }],
      },
    ],
  });
  expect(parseVideoToolInput('edit_timeline', result)).toEqual(result);
  expect(ops[0]).not.toHaveProperty('atSec');
  const split = { op: 'split_clip', clipId: 'a' };
  expect(parseVideoToolInput('edit_timeline', { ops: [split], startSec: 1.25 })).toEqual({
    ops: [{ ...split, atSec: 1.25 }],
  });
  expect(() =>
    parseVideoToolInput('edit_timeline', { ops: [split, split], startSec: 1.25 }),
  ).toThrow(/atSec/);
  expect(() =>
    parseVideoToolInput('write_scene', { code: 'render', atSec: -1, startSec: 1 }),
  ).toThrow(/atSec/);
  expect(() => parseVideoToolInput('inspect_media', { assetId: 'a', frameAtSec: -1 })).toThrow(
    /framesAtSec/,
  );
});

it('底乐、音效与闪避简写经过两次归一化仍只换算一次音量', () => {
  const presetId = 'pulse_investigation';
  const ops = [
    { op: 'set_audio', bgm: presetId },
    { op: 'set_audio', bgm: { bgmId: presetId, volume: 0.16 } },
    {
      op: 'set_audio',
      bgm: { preset: presetId, volume: 0.16, loop: true },
      sfx: [{ preset: 'soft_click', startSec: 1.2, volume: 0.5 }],
      ducking: { volume: 0.35 },
    },
  ];
  const normalized = normalizeVideoToolInput('edit_timeline', { ops });
  expect(normalizeVideoToolInput('edit_timeline', normalized)).toStrictEqual(normalized);
  const parsed = VideoToolSchemas.edit_timeline.input.parse(normalized);
  expect(parsed.ops).toEqual([
    { op: 'set_audio', bgm: { presetId } },
    { op: 'set_audio', bgm: { presetId, gainDb: -15.92 } },
    {
      op: 'set_audio',
      bgm: { presetId, gainDb: -15.92, loopToEnd: true },
      sfx: [{ sfxId: 'click', atSec: 1.2, gainDb: -6.02 }],
      ducking: { enabled: true, gainDb: -9.12 },
    },
  ]);
  expect(parseVideoToolInput('edit_timeline', parsed)).toStrictEqual(parsed);
  expect(ops[1]?.bgm).not.toHaveProperty('gainDb');
});

it('混音保留显式字段和清空语义，线性音量按声源限制，未知预设仍报错', () => {
  const op = 'set_audio';
  const bgm = { assetId: 'a', trackId: 'audio', loopToEnd: false, gainDb: -8 };
  const sfx = { sfxId: 'pop', atSec: 0, trackId: 'fx', gainDb: 0 };
  const ducking = { enabled: false, gainDb: -5 };
  const ops = [
    {
      op,
      bgm: { ...bgm, preset: 'bad', track: 'b', loop: true, volume: 1 },
      sfx: [{ ...sfx, preset: 'bad', startSec: 1, track: 'b', volume: 0 }],
      ducking: { ...ducking, volume: 1 },
    },
    {
      op,
      bgm: { asset: 'a', track: 'audio', volume: 0 },
      sfx: [{ id: 'ding', startSec: 2, track: 'fx', volume: 10 }],
      ducking: { volume: 0.001 },
    },
    { op, bgm: { id: 'tech_pulse', volume: 1 }, ducking: { volume: 2 } },
    { op, bgm: null },
  ];
  expect(parseVideoToolInput('edit_timeline', { ops }).ops).toEqual([
    { op, bgm, sfx: [sfx], ducking },
    {
      op,
      bgm: { assetId: 'a', trackId: 'audio', gainDb: -48 },
      sfx: [{ sfxId: 'ding', atSec: 2, trackId: 'fx', gainDb: 12 }],
      ducking: { enabled: true, gainDb: -24 },
    },
    { op, bgm: { presetId: 'tech_pulse', gainDb: 0 }, ducking: { enabled: true, gainDb: 0 } },
    { op, bgm: null },
  ]);
  expect(() => parseVideoToolInput('edit_timeline', { op, bgm: ' bad ' })).toThrow(/presetId/);
  expect(() =>
    parseVideoToolInput('edit_timeline', { op, sfx: [{ preset: 'bad', atSec: 0 }] }),
  ).toThrow(/sfxId/);
});

it.each([
  [1250, 60, 960, 30],
  [200, 5, 320, 10],
  [640.5, 24.4, 641, 24],
])('预览长边 %i、帧率 %i 取整后限制在抽帧预算内', (maxEdge, fps, edge, rate) => {
  const normalized = normalizeVideoToolInput('preview_canvas', { atSec: [4.72], maxEdge, fps });
  expect(normalizeVideoToolInput('preview_canvas', normalized)).toStrictEqual(normalized);
  expect(VideoToolSchemas.preview_canvas.input.parse(normalized)).toMatchObject({
    atSec: [4.72],
    maxEdge: edge,
    fps: rate,
  });
});

it('预览秒数和区间简写、单句旁白及导出大小写直接通过桥接入口', () => {
  expect(
    parseVideoToolInput('preview_canvas', { atSec: 2.5, aspectRatio: '9:16', planId: 'p' }),
  ).toMatchObject({ atSec: [2.5], aspectRatio: '9:16', planId: 'p' });
  const times = { startSec: 0, endSec: 2.5 };
  for (const args of [times, { rangeSec: times }])
    expect(parseVideoToolInput('preview_canvas', args)).toMatchObject({ rangeSec: [0, 2.5] });
  expect(() => parseVideoToolInput('preview_canvas', { startSec: 3, endSec: 1 })).toThrow(
    /rangeSec/,
  );
  expect(
    parseVideoToolInput('speak_narration', {
      text: ' 新台词 ',
      startSec: 0,
      clipId: 'a',
      voice: 'demo',
    }),
  ).toEqual({ items: [{ text: '新台词', atSec: 0, clipId: 'a' }], voice: 'demo' });
  expect(parseVideoToolInput('speak_narration', { clipId: 'a', alignOnly: true })).toEqual({
    clipIds: ['a'],
    alignOnly: true,
  });
  expect(parseVideoToolInput('export_work', { resolution: '1080P', preset: null })).toEqual({
    kind: 'video',
    resolution: '1080p',
  });
});

it('组合查询保留技能正文和大纲，引用文件简写不绕过路径校验', () => {
  const skills = [
    { name: 'packaging', file: 'references/templates.md' },
    { name: 'voice-audio', file: 'audio' },
  ];
  expect(parseVideoToolInput('inspect_work', { skills })).toMatchObject({
    skills: [
      { name: 'packaging', file: 'templates.md' },
      { name: 'voice-audio', file: 'audio.md' },
    ],
  });
  expect(
    parseVideoToolInput('inspect_work', { skill: 'packaging/references/templates.md' }),
  ).toMatchObject({ skill: { name: 'packaging', file: 'templates.md' } });
  expect(() =>
    parseVideoToolInput('inspect_work', { skill: { name: 'a', file: '../secret.md' } }),
  ).toThrow(/示例/);
  const combined = { markdown: '## 技能', outline: { totalDurationSec: 2.5 } };
  expect(buildCompactMcpToolResult(combined).content).toEqual([
    { type: 'text', text: JSON.stringify(combined) },
  ]);
  expect(buildCompactMcpToolResult({ markdown: '## 技能' }).content).toEqual([
    { type: 'text', text: '## 技能' },
  ]);
  expect(buildTimingNote(combined)).toContain('2.500 秒');
});

it('桥接层可校验隐藏命令但拒绝创作者命令', () => {
  const commands = [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }];
  expect(parseVideoToolInput('edit_timeline', { commands })).toEqual({ commands });
  expect(() =>
    parseVideoToolInput('edit_timeline', { commands: [{ type: 'unlock_clip', clipId: 'a' }] }),
  ).toThrow(/参数校验失败/);
});

it('配音摘要使用实测秒数并隐藏路径，审片保留角色、质量与修复提示', () => {
  const timing = buildTimingNote({ durationSecByClip: { intro: 1.25, '/Users/private/voice': 2 } });
  expect(timing).toContain('3.250 秒');
  expect(timing).not.toContain('private');
  const frames = [
    { frameIndex: 3, timeSec: 0.1, sampleRole: 'seam_mid', issues: [{ kind: 'text_occluded' }] },
  ];
  const review = { staticWarnings: ['停留较长'] };
  expect(buildCompactMcpToolResult({ frames, review }).structuredContent).toMatchObject({
    frames,
    review,
  });
  const note = buildQualityNote({ frames, diagnostics: [{ code: 'empty_opening' }] });
  expect(note).toContain('需修复问题：text_occluded');
  expect(note).toContain('可选建议（无需强制修改）：empty_opening');
});

it.each([
  ['agent-01-state.html', 'agent-01-state.ts'],
  ['scenes/chart.jsx', 'chart.ts'],
  [' scenes/.staging/a.SVG ', 'a.ts'],
  ['scenes/chart.mjs', 'chart.ts'],
  ['demo.js', 'demo.ts'],
  ['demo.htm', 'demo.ts'],
  ['scenes/view.tsx', 'view.tsx'],
])('画面文件名 %s 归一化后保留时间并通过契约', (fileName, expected) => {
  const input = Object.freeze({ fileName, runtime: 'html', code: 'render', startSec: 1 });
  const normalized = normalizeVideoToolInput('write_scene', input);
  expect(normalizeVideoToolInput('write_scene', normalized)).toStrictEqual(normalized);
  expect(VideoToolSchemas.write_scene.input.parse(normalized)).toMatchObject({
    fileName: expected,
    atSec: 1,
  });
});

it.each(['../a.html', 'scenes/../a.html', 'scenes/scenes/a.html', 'C:\\a.js'])(
  '非法画面路径 %s 重复归一化后仍由契约拒绝',
  (fileName) => {
    const normalized = normalizeVideoToolInput('write_scene', { fileName, code: 'render' });
    expect(normalizeVideoToolInput('write_scene', normalized)).toStrictEqual(normalized);
    expect(VideoToolSchemas.write_scene.input.safeParse(normalized).success).toBe(false);
  },
);

it('三种提案只截短顶层方案标题，重复归一化不改变结果', () => {
  const title = '开场'.repeat(12);
  const inputs = {
    write_scene: { code: 'render' },
    speak_narration: { text: '旁白', atSec: 0 },
    edit_timeline: { op: 'split_clip', clipId: 'intro', atSec: 1 },
  };
  for (const name of ['write_scene', 'speak_narration', 'edit_timeline'] as const) {
    const input = Object.freeze({ ...inputs[name], plan: '  ' + title + '额外说明  ' });
    const normalized = normalizeVideoToolInput(name, input);
    expect(normalizeVideoToolInput(name, normalized)).toStrictEqual(normalized);
    expect(VideoToolSchemas[name].input.parse(normalized)).toMatchObject({ plan: title });
    expect(parseVideoToolInput(name, input)).toMatchObject({ plan: title });
  }
  expect(normalizeVideoToolInput('write_scene', { plan: '  短标题  ' })).toEqual({
    plan: '短标题',
  });
  expect(() => parseVideoToolInput('write_scene', { code: 'render', plan: '  ' })).toThrow(/plan/);
});
