import { describe, expect, it } from 'vitest';
import {
  ASR_PROTOCOL_VERSION,
  AppConfigSchema,
  DEFAULT_ASR_MCP_TOOL_NAME,
  DesktopRequestSchema,
  RecognitionTranscriptSchema,
  SpeechRecognitionConfigSchema,
  SpeechRecognitionSummarySchema,
  WorkbenchSnapshotSchema,
  type DesktopRequest,
} from '../src/index.js';
import { emptySnapshot } from './fixtures.js';

describe('语音识别配置与 IPC 契约', () => {
  it('缺省配置为 openai_plugin，且老 config.json 缺少该字段时解析不报错', () => {
    const emptyConfig = AppConfigSchema.parse({});
    expect(emptyConfig.speechRecognition).toEqual({ driver: 'openai_plugin' });

    const legacyConfigJson = JSON.stringify({
      uiTheme: 'dark',
      plugins: {
        openai_speech: { enabled: true, settings: { baseUrl: 'https://speech.example.test/v1' } },
      },
      speechProfiles: [],
    });
    const parsed = AppConfigSchema.parse(JSON.parse(legacyConfigJson));
    expect(parsed.speechRecognition).toEqual({ driver: 'openai_plugin' });
  });

  it('mcp 驱动配置填充默认工具名和语言，拒绝空字节与非法字段', () => {
    expect(SpeechRecognitionConfigSchema.parse({ driver: 'mcp' })).toEqual({
      driver: 'mcp',
      command: '',
      args: '',
      toolName: DEFAULT_ASR_MCP_TOOL_NAME,
      language: 'auto',
    });

    expect(
      SpeechRecognitionConfigSchema.parse({
        driver: 'mcp',
        command: '/opt/venv/bin/python',
        args: 'server.py --model paraformer',
        toolName: ' custom_asr ',
        language: 'zh',
      }),
    ).toEqual({
      driver: 'mcp',
      command: '/opt/venv/bin/python',
      args: 'server.py --model paraformer',
      toolName: 'custom_asr',
      language: 'zh',
    });

    for (const invalid of [
      { driver: 'unknown' },
      { driver: 'openai_plugin', command: 'python' },
      { driver: 'mcp', command: 'bad\u0000cmd' },
      { driver: 'mcp', args: 'bad\u0000arg' },
      { driver: 'mcp', toolName: '   ' },
      { driver: 'mcp', language: 'fr' },
    ]) {
      expect(SpeechRecognitionConfigSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it('桌面请求支持 save_speech_recognition 与 test_speech_recognition，快照默认只读冻结', () => {
    const saveReq = {
      type: 'save_speech_recognition',
      config: { driver: 'mcp', command: 'node', args: 'asr.mjs' },
    } satisfies DesktopRequest;
    expect(DesktopRequestSchema.parse(saveReq)).toEqual({
      type: 'save_speech_recognition',
      config: {
        driver: 'mcp',
        command: 'node',
        args: 'asr.mjs',
        toolName: DEFAULT_ASR_MCP_TOOL_NAME,
        language: 'auto',
      },
    });

    expect(DesktopRequestSchema.parse({ type: 'test_speech_recognition' })).toEqual({
      type: 'test_speech_recognition',
    });

    const snapshot = WorkbenchSnapshotSchema.parse(emptySnapshot);
    expect(snapshot.speechRecognition).toEqual({
      driver: 'openai_plugin',
      localModelId: '',
      configured: false,
      command: '',
      args: '',
      toolName: DEFAULT_ASR_MCP_TOOL_NAME,
      language: 'auto',
      hasSecret: false,
      openaiPluginConfigured: false,
      testState: { status: 'idle' },
    });
    expect(Object.isFrozen(snapshot.speechRecognition)).toBe(true);
    expect(
      SpeechRecognitionSummarySchema.safeParse({
        driver: 'mcp',
        configured: true,
        apiKey: 'should-be-rejected',
      }).success,
    ).toBe(false);
  });
});

describe('RecognitionTranscriptSchema 不变量', () => {
  it('接受合规的词级、句级（空 words）与空结果（空 segments）', () => {
    const wordLevel = RecognitionTranscriptSchema.parse({
      language: 'zh',
      engine: { name: 'sherpa-onnx', model: 'paraformer-zh' },
      durationTicks: 180_000,
      segments: [
        {
          startTick: 6_000,
          endTick: 60_000,
          text: '大家好',
          words: [
            { text: '大', startTick: 6_000, endTick: 20_000 },
            { text: '家', startTick: 20_000, endTick: 40_000 },
            { text: '好', startTick: 40_000, endTick: 60_000 },
          ],
        },
        {
          startTick: 60_000,
          endTick: 120_000,
          text: '只有句级时间',
        },
      ],
    });
    expect(wordLevel.protocol).toBe(ASR_PROTOCOL_VERSION);
    expect(wordLevel.segments[1]?.words).toEqual([]);

    const empty = RecognitionTranscriptSchema.parse({ segments: [] });
    expect(empty).toEqual({ protocol: ASR_PROTOCOL_VERSION, segments: [] });
  });

  it('拒绝乱序、重叠、越界与非整数刻度的句段或词', () => {
    const invalidCases = [
      // 句段倒序
      {
        segments: [
          { startTick: 60_000, endTick: 120_000, text: '后', words: [] },
          { startTick: 0, endTick: 30_000, text: '先', words: [] },
        ],
      },
      // 句段重叠
      {
        segments: [
          { startTick: 0, endTick: 60_000, text: '一', words: [] },
          { startTick: 59_999, endTick: 120_000, text: '二', words: [] },
        ],
      },
      // 句段超出 durationTicks
      {
        durationTicks: 100_000,
        segments: [{ startTick: 0, endTick: 100_001, text: '超界', words: [] }],
      },
      // 词早于所属句段 startTick
      {
        segments: [
          {
            startTick: 10_000,
            endTick: 60_000,
            text: '词越左界',
            words: [{ text: '词', startTick: 9_999, endTick: 20_000 }],
          },
        ],
      },
      // 词晚于所属句段 endTick
      {
        segments: [
          {
            startTick: 10_000,
            endTick: 60_000,
            text: '词越右界',
            words: [{ text: '词', startTick: 20_000, endTick: 60_001 }],
          },
        ],
      },
      // 词之间重叠
      {
        segments: [
          {
            startTick: 0,
            endTick: 60_000,
            text: '重叠词',
            words: [
              { text: '重', startTick: 0, endTick: 30_001 },
              { text: '叠', startTick: 30_000, endTick: 60_000 },
            ],
          },
        ],
      },
      // 浮点刻度
      {
        segments: [{ startTick: 0.5, endTick: 60_000, text: '浮点', words: [] }],
      },
      // 错误协议版本
      {
        protocol: 'linetest-asr/2',
        segments: [],
      },
    ];

    for (const candidate of invalidCases) {
      expect(RecognitionTranscriptSchema.safeParse(candidate).success).toBe(false);
    }
  });
});
