import { describe, expect, it } from 'vitest';
import {
  SceneBranches,
  ModificationCardSchema,
  VideoToolSchemas,
  type VideoToolName,
} from '@linetest/contracts';
import { z } from 'zod';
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
      durationByClip: { 'voice-1': 180000 },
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
      durationByClip: { 'voice-1': 180000 },
      visualSynced: true,
    });
    expect(text).not.toContain('"commands"');
    expect(text).not.toContain('"words"');

    const partial = buildCompactMcpToolResult({
      card,
      synthesizedClipIds: ['voice-1'],
      durationByClip: { 'voice-1': 180000 },
      visualSynced: true,
      failedClips: [{ clipId: 'voice-2', reason: '单句配音超时（超过 120 秒无响应）' }],
      remainingClipIds: ['voice-3'],
      message: '已完成 1 句，失败 1 句：voice-2（单句配音超时（超过 120 秒无响应））',
    });
    const partialText = partial.content[0]?.type === 'text' ? partial.content[0].text : '';
    expect(partialText.startsWith('已完成 1 句，失败 1 句：voice-2')).toBe(true);
    expect(partial.structuredContent).toMatchObject({
      synthesizedClipIds: ['voice-1'],
      failedClips: [{ clipId: 'voice-2', reason: '单句配音超时（超过 120 秒无响应）' }],
      remainingClipIds: ['voice-3'],
    });

    const clamped = buildCompactMcpToolResult({
      card,
      synthesizedClipIds: ['voice-1'],
      durationByClip: { 'voice-1': 180000 },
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
      beatsNeedRealign: ['overlay-act1'],
      message: '有 1 个主画受最小时长安全边界钳位',
    });
    const clampedText = clamped.content[0]?.type === 'text' ? clamped.content[0].text : '';
    expect(clampedText.startsWith('有 1 个主画受最小时长安全边界钳位\n')).toBe(true);
    expect(clamped.structuredContent).toMatchObject({
      clampedMainClips: [{ clipId: 'main-1', unappliedSeconds: 2.74 }],
      beatsNeedRealign: ['overlay-act1'],
    });

    const relaxedOnly = buildCompactMcpToolResult({
      card,
      synthesizedClipIds: ['voice-1'],
      durationByClip: { 'voice-1': 180000 },
      visualSynced: true,
      occlusionRelaxedMainClipIds: ['main-1'],
      message:
        '以下 1 个主画被原理模板完全遮挡，已按画面不可见放开动画时长限制以充分收拢镜头：「第一幕主画」（clipId main-1）',
    });
    const relaxedText = relaxedOnly.content[0]?.type === 'text' ? relaxedOnly.content[0].text : '';
    expect(
      relaxedText.startsWith(
        '以下 1 个主画被原理模板完全遮挡，已按画面不可见放开动画时长限制以充分收拢镜头：「第一幕主画」（clipId main-1）\n',
      ),
    ).toBe(true);
    expect(relaxedOnly.structuredContent).toMatchObject({
      occlusionRelaxedMainClipIds: ['main-1'],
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
    const parsed = SceneBranches.primitive.input.safeParse({
      summary: '坏入参',
      clipId: 'c1',
      takeId: 't1',
      label: 'v1',
      scene: { kind: 'primitive_scene', objects: [{ id: 'o1', kind: 'unknown_kind' }] },
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const msg = formatToolInputError('propose_scene', parsed.error);
      expect(msg).toContain('propose_scene 参数校验失败');
      expect(msg).toContain('scene.objects');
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

  it('add_media(generate) 返回分离缩略图块并同步压缩可选修改卡', () => {
    const card = ModificationCardSchema.parse({
      cardId: 'card-img-1',
      status: 'pending',
      summary: '将生成图片加入时间轴',
      commands: [
        {
          type: 'add_clip',
          trackId: 'overlay',
          clip: {
            id: 'clip-gen-1',
            title: '封面图',
            activeTakeId: 'take-1',
            range: { startTick: 0, endTick: 240_000 },
            takes: [
              {
                id: 'take-1',
                label: '封面图',
                payload: { kind: 'media', assetId: 'asset-img-1', stream: 'visual' },
              },
            ],
          },
        },
      ],
      tunableParams: [],
      stagingScenePaths: [],
    });

    const result = buildCompactMcpToolResult({
      assetId: 'asset-img-1',
      path: 'assets/generated/abc.png',
      deduplicated: false,
      thumbnail: { mimeType: 'image/jpeg', data: 'dGh1bWI=' },
      card,
    });

    expect(result.content.map((b) => b.type)).toEqual(['image', 'text']);
    expect(result.structuredContent).toEqual({
      assetId: 'asset-img-1',
      path: 'assets/generated/abc.png',
      deduplicated: false,
      thumbnail: true,
      card: {
        cardId: 'card-img-1',
        shortId: '#card-img',
        status: 'pending',
        summary: '将生成图片加入时间轴',
        commandCount: 1,
        affectedClipIds: ['clip-gen-1'],
      },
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

    for (const toolName of [
      'propose_timeline_edit',
      'propose_scene',
      'propose_auto_edit',
    ] as const) {
      const schema = mcpInputSchemaFor(toolName) as {
        properties?: Record<string, unknown>;
      };
      expect(schema.properties).toHaveProperty('supersedesCardId');
    }
    const withdrawSchema = mcpInputSchemaFor('withdraw_change_card') as {
      properties?: Record<string, unknown>;
    };
    expect(withdrawSchema.properties).toHaveProperty('cardId');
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
  const frames = [{ frameIndex: 3, issues: [] }];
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

it('批量配音忽略模型误填的空 text/takeLabel，preview(frames) 误传 clipId 时给可操作提示', () => {
  expect(
    parseVideoToolInput('propose_narration', {
      mode: 'synthesize',
      clipIds: ['vo-1', 'vo-2'],
      syncVisualTrack: true,
      text: '',
      takeLabel: '   ',
    }),
  ).toMatchObject({ mode: 'synthesize', clipIds: ['vo-1', 'vo-2'], syncVisualTrack: true });
  expect(() =>
    parseVideoToolInput('preview', { mode: 'frames', frameIndices: [0, 30], clipId: 'clip-1' }),
  ).toThrow(/storyboard/u);
});

it('外部 ACP 共享层自动吸附 BGM ≤ 0.2s 微重叠，误建空 custom_scene 时指引 propose_custom_scene', () => {
  const aligned = parseVideoToolInput('propose_auto_edit', {
    kind: 'audio_package',
    summary: '分段配乐',
    bgmSegments: [
      { presetId: 'editorial_groove', startTick: 0, endTick: 606_000 },
      { presetId: 'minimal_focus', startTick: 600_000, endTick: 1_200_000 },
    ],
  });
  expect(aligned).toMatchObject({
    bgmSegments: [
      { presetId: 'editorial_groove', startTick: 0, endTick: 600_000 },
      { presetId: 'minimal_focus', startTick: 600_000, endTick: 1_200_000 },
    ],
  });
  expect(() =>
    parseVideoToolInput('propose_timeline_edit', {
      summary: '占位',
      commands: [
        {
          type: 'add_clip',
          trackId: 'main',
          clip: {
            id: 'm1',
            title: '第一幕',
            range: { startTick: 0, endTick: 60_000 },
            activeTakeId: 'a',
            takes: [{ id: 'a', label: '初稿', payload: { kind: 'custom_scene', path: '' } }],
          },
        },
      ],
    }),
  ).toThrow(/propose_custom_scene/u);
  expect(
    buildTimingNote({
      clipId: 'vo-1',
      durationTicks: 120_000,
      workDurationTicks: 600_000,
      words: [{ id: 'w1', text: '测试四字', startTick: 0, endTick: 120_000 }],
    }),
  ).toContain('vo-1 2.00s（4字，2.0字/秒）；全片当前 10.000 秒。');
  const note = buildQualityNote({
    diagnostics: [{ code: 'text_occluded' }, { code: 'empty_opening' }],
  });
  expect(note).toContain('需修复问题：text_occluded');
  expect(note).toContain('可选建议（无需强制修改）：empty_opening');
});

it('audio_package 自动清理默认 audioTrackId/voiceTrackId 提示，且自定义画面 props Schema 明确禁止作品变量', () => {
  const cleaned = parseVideoToolInput('propose_auto_edit', {
    kind: 'audio_package',
    summary: '双段配乐加默认轨道提示',
    audioTrackId: 'audio',
    voiceTrackId: 'voice',
    bgmSegments: [
      { presetId: 'minimal_focus', startTick: 0, endTick: 606_000 },
      { presetId: 'editorial_groove', startTick: 600_000, endTick: 1_200_000 },
    ],
  });
  expect(cleaned).toMatchObject({
    kind: 'audio_package',
    bgmSegments: [
      { presetId: 'minimal_focus', startTick: 0, endTick: 600_000 },
      { presetId: 'editorial_groove', startTick: 600_000, endTick: 1_200_000 },
    ],
  });
  expect(() =>
    parseVideoToolInput('propose_auto_edit', {
      kind: 'audio_package',
      summary: '指定自定义轨道仍报错',
      audioTrackId: 'bgm-custom',
      bgm: { presetId: 'minimal_focus' },
    }),
  ).toThrow(/audioTrackId/u);
  const customSceneSchema = JSON.stringify(mcpInputSchemaFor('propose_custom_scene'));
  expect(customSceneSchema).toContain('不支持作品变量');
});

it('read_skill 与 audio_package 容错常见路径/简写/秒换算，同时严守路径穿越拦截', () => {
  expect(
    parseVideoToolInput('read_skill', { name: 'voice-audio', file: 'references/audio.md' }),
  ).toEqual({ name: 'voice-audio', file: 'audio.md' });
  expect(parseVideoToolInput('read_skill', { name: 'packaging/references/templates.md' })).toEqual({
    name: 'packaging',
    file: 'templates.md',
  });
  expect(
    parseVideoToolInput('read_skill', {
      items: [
        { name: 'explainer', file: '' },
        { name: 'voice-audio', file: 'voice-audio/references/audio.md' },
        { name: 'packaging', file: 'effects' },
      ],
    }),
  ).toEqual({
    items: [
      { name: 'explainer' },
      { name: 'voice-audio', file: 'audio.md' },
      { name: 'packaging', file: 'effects.md' },
    ],
  });
  expect(() =>
    parseVideoToolInput('read_skill', { name: 'voice-audio', file: '../secret.md' }),
  ).toThrow(/示例：/u);

  expect(
    parseVideoToolInput('propose_auto_edit', {
      kind: 'audio_package',
      summary: '底乐字符串简写与顶层参数收口',
      bgm: 'cosmic_pad',
      gainDb: -12,
      loopToEnd: true,
      fadeInSec: 0.5,
      fadeOutTicks: 36_000,
      duckingEnabled: true,
      duckingGainDb: -9,
      sfx: [
        { sfxId: 'impact', atTick: 6_000 },
        { sfxId: 'whoosh', startSec: 2.5 },
      ],
    }),
  ).toMatchObject({
    bgm: {
      presetId: 'cosmic_pad',
      gainDb: -12,
      loopToEnd: true,
      fadeInTicks: 30_000,
      fadeOutTicks: 36_000,
    },
    audioMix: { duckingEnabled: true, duckingGainDb: -9 },
    sfx: [
      { sfxId: 'impact', startTick: 6_000 },
      { sfxId: 'whoosh', startTick: 150_000 },
    ],
  });
  expect(
    parseVideoToolInput('propose_auto_edit', {
      kind: 'audio_package',
      summary: '整片循环带多余 durationTicks 自动清理',
      bgm: { presetId: 'cosmic_pad', loopToEnd: true, durationTicks: 1_200_000 },
    }),
  ).toMatchObject({ bgm: { presetId: 'cosmic_pad', loopToEnd: true } });
  expect(
    parseVideoToolInput('propose_auto_edit', {
      kind: 'audio_package',
      summary: 'bgm 传起止时间自动转 bgmSegments',
      bgm: { presetId: 'editorial_groove', startSec: 1, durationSec: 10, gainDb: -12 },
    }),
  ).toMatchObject({
    bgmSegments: [
      {
        presetId: 'editorial_groove',
        startTick: 60_000,
        endTick: 660_000,
        gainDb: -12,
        loop: true,
      },
    ],
  });
});

it('export、narration、preview、scene、templates 与 inspect_clip 容错高频别名并附带纠错示例', () => {
  expect(
    parseVideoToolInput('export', {
      kind: 'video',
      aspectRatio: '16:9',
      resolution: '1080P',
      fps: 30,
      preset: null,
    }),
  ).toMatchObject({ kind: 'video', aspectRatio: '16:9', resolution: '1080p', fps: 30 });
  expect(
    parseVideoToolInput('propose_narration', { mode: 'synthesize', clipId: 'vo-1' }),
  ).toMatchObject({ mode: 'synthesize', clipIds: ['vo-1'] });
  expect(
    parseVideoToolInput('propose_narration', { mode: 'align', clipIds: ['vo-1'] }),
  ).toMatchObject({ mode: 'align', clipId: 'vo-1' });
  expect(parseVideoToolInput('preview', { mode: 'frames', frameIndex: 15 })).toMatchObject({
    mode: 'frames',
    frameIndices: [15],
  });
  expect(parseVideoToolInput('preview', { mode: 'frames', clipId: 'c1' })).toMatchObject({
    mode: 'storyboard',
    clipId: 'c1',
  });
  expect(
    parseVideoToolInput('propose_scene', {
      summary: '省略 kind 与 label 别名',
      templateId: 'html_kinetic_headline',
      title: '开场大字',
      label: '第 1 版',
      startSec: 2,
      durationSec: 4,
      props: null,
    }),
  ).toMatchObject({
    kind: 'template',
    clipTitle: '开场大字',
    takeLabel: '第 1 版',
    startTick: 120_000,
    durationTicks: 240_000,
  });
  expect(parseVideoToolInput('inspect_template', { templateId: 'html_kinetic_headline' })).toEqual({
    id: 'html_kinetic_headline',
  });
  expect(parseVideoToolInput('apply_style_kit', { id: 'style_deep_space' })).toEqual({
    styleKitId: 'style_deep_space',
  });
  expect(parseVideoToolInput('inspect_clip', { clipId: 'c1', clipIds: ['c1'] })).toMatchObject({
    clipId: 'c1',
  });
  expect(() => parseVideoToolInput('export', { kind: 'video', badKey: 1 })).toThrow(/示例：/u);
});
