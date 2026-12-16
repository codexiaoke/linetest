import { describe, expect, it } from 'vitest';
import {
  AppConfigSchema,
  BGM_PRESET_CATALOG,
  BgmPresetIdSchema,
  CustomHttpResponseModeSchema,
  DesktopRequestSchema,
  EffectSpecSchema,
  MediaPayloadSchema,
  NarrationPayloadSchema,
  NARRATION_DUCKING,
  ProjectedWorkSchema,
  PronunciationRuleSchema,
  ProposedCommandSchema,
  SpeechDriverKindSchema,
  SpeechProfileSchema,
  SpeechProfileSummarySchema,
  TrackSchema,
  VideoToolSchemas,
  WorkAudioMixConfigSchema,
  WorkbenchSnapshotSchema,
  WorkCommandSchema,
  WorkDocumentSchema,
  effectiveDuckGainDb,
  type DesktopRequest,
} from '../src/index.js';
import { asset, clip, emptySnapshot, work } from './fixtures.js';

const driverKinds = [
  'openai_compat',
  'doubao_tts',
  'minimax_tts',
  'dashscope_cosyvoice',
  'azure_speech',
  'elevenlabs_tts',
  'fish_audio',
  'google_tts',
  'mcp_speech',
  'custom_http',
  'local_model',
] as const;
const publicProfile = {
  id: 'speech-http',
  name: '自定义配音',
  driver: 'custom_http',
  voice: 'demo',
  model: 'demo-model',
  speed: 1.2,
  baseUrl: 'https://example.invalid',
  region: 'demo-region',
  appId: 'demo-app',
  resourceId: 'demo-resource',
  groupId: 'demo-group',
  emotion: 'calm',
  language: 'zh-CN',
  responseMode: 'json_hex',
  responseAudioPath: 'result.audio',
  sampleRate: 48_000,
} as const;
const privateFields = {
  apiKey: 'synthetic-key',
  accessToken: 'synthetic-token',
  headers: { Authorization: 'synthetic-header' },
  bodyTemplate: '{"text":"{{text}}"}',
  extra: { option: [1, null, { key: 'synthetic-value' }] },
};
const profile = { ...publicProfile, ...privateFields };
const summary = {
  ...publicProfile,
  enabled: false,
  configured: true,
  hasSecret: true,
  supportsTimestamps: false,
};
const rule = { id: 'abbreviation', term: 'SQL', reading: 'S Q L', caseSensitive: false };
const legacyGain = {
  id: 'volume',
  kind: 'gain',
  range: { startTick: 0, endTick: 6_000 },
  gainDb: -3,
};
const legacyTrack = { id: 'voiceover', title: '旁白', kind: 'voice', clips: [] };

it('循环相位兼容旧媒体，只能随循环播放保存', () => {
  const media = { kind: 'media', stream: 'audio', assetId: asset.id };
  const loop = { mode: 'play', speed: 1, reverse: false, loop: true };
  expect(MediaPayloadSchema.parse(media)).toEqual(media);
  expect(
    MediaPayloadSchema.parse({
      ...media,
      playback: loop,
      loopOffsetTicks: 0,
      loopOffsetCarryTicks: 60_000,
    }),
  ).toMatchObject({ loopOffsetTicks: 0, loopOffsetCarryTicks: 60_000 });
  for (const fields of [
    { loopOffsetTicks: 0 },
    { playback: { ...loop, loop: false }, loopOffsetTicks: 0 },
    { playback: { mode: 'freeze', sourceFrame: 0 }, loopOffsetTicks: 0 },
    { playback: loop, loopOffsetTicks: -1 },
    { playback: loop, loopOffsetTicks: 0.5 },
    { playback: loop, loopOffsetCarryTicks: 60_000 },
    { playback: loop, loopOffsetTicks: Number.MAX_SAFE_INTEGER, loopOffsetCarryTicks: 1 },
  ])
    expect(MediaPayloadSchema.safeParse({ ...media, ...fields }).success).toBe(false);
});

describe('语音配置', () => {
  it.each(driverKinds)('接受 %s 驱动并启用缺省配置', (driver) => {
    const minimal = { id: 'speech', name: ' 配音 ', driver };
    expect(SpeechDriverKindSchema.parse(driver)).toBe(driver);
    expect(SpeechProfileSchema.parse(minimal)).toEqual({ ...minimal, name: '配音', enabled: true });
  });

  it('限制驱动、响应编码、配置档名称、语速和采样率', () => {
    expect(SpeechDriverKindSchema.options).toEqual(driverKinds);
    expect(CustomHttpResponseModeSchema.options).toEqual([
      'binary_wav',
      'pcm_16le',
      'json_base64',
      'json_hex',
    ]);
    expect(SpeechProfileSchema.parse(profile)).toEqual({ ...profile, enabled: true });
    expect(SpeechProfileSchema.parse({ ...profile, enabled: false }).enabled).toBe(false);
    for (const fields of [
      { driver: 'unsupported' },
      { responseMode: 'json' },
      { name: ' ' },
      { name: '字'.repeat(81) },
      { speed: 0.49 },
      { speed: 2.01 },
      { sampleRate: 7_999 },
      { sampleRate: 96_001 },
      { sampleRate: 44_100.5 },
      { headers: { Authorization: 5 } },
    ])
      expect(SpeechProfileSchema.safeParse({ ...profile, ...fields }).success).toBe(false);
  });

  it('本机完整配置保留凭据，语音配置摘要与工作台快照拒绝每个私有字段', () => {
    const config = AppConfigSchema.parse({
      speechProfiles: [profile],
      activeSpeechProfileId: profile.id,
    });
    expect(config.speechProfiles).toEqual([{ ...profile, enabled: true }]);
    expect(config.activeSpeechProfileId).toBe(profile.id);
    expect(SpeechProfileSummarySchema.parse(summary)).toEqual(summary);
    expect(SpeechProfileSummarySchema.safeParse(publicProfile).success).toBe(false);

    const snapshot = WorkbenchSnapshotSchema.parse({
      ...emptySnapshot,
      speechProfiles: [summary],
      activeSpeechProfileId: summary.id,
    });
    expect(snapshot.speechProfiles).toEqual([summary]);
    expect(snapshot.activeSpeechProfileId).toBe(summary.id);
    expect(Object.isFrozen(snapshot.speechProfiles)).toBe(true);
    expect(Object.isFrozen(snapshot.speechProfiles[0])).toBe(true);
    for (const [key, value] of Object.entries(privateFields)) {
      expect(snapshot.speechProfiles[0]).not.toHaveProperty(key);
      const leaked = { ...summary, [key]: value };
      expect(SpeechProfileSummarySchema.safeParse(leaked).success).toBe(false);
      expect(
        WorkbenchSnapshotSchema.safeParse({ ...emptySnapshot, speechProfiles: [leaked] }).success,
      ).toBe(false);
    }
  });

  it('术语和读音去除两端空格，并限制长度与额外字段', () => {
    expect(PronunciationRuleSchema.parse({ ...rule, term: ' SQL ', reading: ' S Q L ' })).toEqual(
      rule,
    );
    expect(
      PronunciationRuleSchema.parse({ id: 'rule', term: '行', reading: 'háng' }),
    ).not.toHaveProperty('caseSensitive');
    for (const fields of [
      { term: ' ' },
      { term: '字'.repeat(81) },
      { reading: '' },
      { reading: '字'.repeat(121) },
      { replacement: '多余字段' },
    ])
      expect(PronunciationRuleSchema.safeParse({ ...rule, ...fields }).success).toBe(false);
  });
});

describe('作品混音', () => {
  it('音频包装复用半开区间，接受乱序、相邻和留白，拒绝来源歧义、重叠和越界', () => {
    const parse = (fields: object) =>
      VideoToolSchemas.propose_auto_edit.input.parse({
        kind: 'audio_package',
        summary: '分段配乐',
        ...fields,
      });
    const bgm = { presetId: 'pulse_investigation' };
    const range = { startTick: 0, endTick: 60_000 };
    const part = { ...bgm, ...range };
    for (const source of [{}, { ...bgm, assetId: 'music' }]) {
      expect(() => parse({ bgm: source })).toThrow('二选一');
      expect(() => parse({ bgmSegments: [{ ...range, ...source }] })).toThrow('二选一');
    }
    expect(() => parse({ bgm, bgmSegments: [part] })).toThrow('互斥');
    expect(() =>
      parse({
        bgmSegments: [{ ...part, startTick: 59_999, endTick: 70_000, trackId: 'other' }, part],
      }),
    ).toThrow(/第 2 段.*第 1 段.*重叠 1 刻度/u);
    for (const fields of [
      { endTick: 0 },
      { startTick: 60_000 },
      { startTick: 60_001 },
      { startTick: -1 },
      { fadeInTicks: -1 },
      { fadeOutTicks: 0.5 },
      { gainDb: 13 },
    ])
      expect(() => parse({ bgmSegments: [{ ...part, ...fields }] })).toThrow();
    expect(() => parse({ bgm: { ...bgm, fadeInTicks: -1 } })).toThrow();
    const parts = Array.from({ length: 17 }, (_, i) => ({
      ...part,
      startTick: i * 60_000,
      endTick: (i + 1) * 60_000,
    })).reverse();
    expect(() => parse({ bgmSegments: parts.slice(1) })).not.toThrow();
    expect(() => parse({ bgmSegments: parts })).toThrow();
    expect(() => parse({ bgmSegments: [], bgm: undefined, audioMix: {} })).toThrow();
    const sfx = Array.from({ length: 65 }, (_, i) => ({ sfxId: 'marker', startTick: i * 20_000 }));
    expect(() => parse({ sfx: sfx.slice(1) })).not.toThrow();
    expect(() => parse({ sfx })).toThrow();
  });

  it('九套底乐对应唯一预设 ID，每套循环恰好 960000 刻度', () => {
    expect(BGM_PRESET_CATALOG.map(({ id }) => id)).toEqual(BgmPresetIdSchema.options);
    expect(BgmPresetIdSchema.options).toEqual([
      'cosmic_pad',
      'tech_pulse',
      'minimal_focus',
      'documentary_bass',
      'coastal_breeze',
      'sunset_lofi',
      'ocean_ambience',
      'pulse_investigation',
      'editorial_groove',
    ]);
    expect(BGM_PRESET_CATALOG.map(({ bpm }) => bpm)).toEqual([
      undefined,
      120,
      undefined,
      120,
      120,
      90,
      undefined,
      108,
      116,
    ]);
    for (const preset of BGM_PRESET_CATALOG) {
      expect(preset.beatsPerBar).toBe(preset.bpm ? 4 : undefined);
      expect(preset.ambience).toBe(preset.id === 'ocean_ambience' ? true : undefined);
    }
    for (const { id, label, description, durationTicks } of BGM_PRESET_CATALOG) {
      expect(BgmPresetIdSchema.parse(id)).toBe(id);
      expect(label.trim()).not.toBe('');
      expect(description.trim()).not.toBe('');
      expect(durationTicks).toBe(960_000);
    }
  });

  it('轨道接受静音、独奏和增益；增益特效接受非负整数淡入淡出', () => {
    const track = { ...legacyTrack, muted: true, solo: false, gainDb: -48 };
    expect(TrackSchema.parse(track)).toEqual(track);
    expect(TrackSchema.parse({ ...track, gainDb: 12 }).gainDb).toBe(12);
    for (const fields of [{ gainDb: -49 }, { gainDb: 13 }, { muted: 1 }, { solo: 'true' }])
      expect(TrackSchema.safeParse({ ...track, ...fields }).success).toBe(false);

    const gain = { ...legacyGain, fadeInTicks: 0, fadeOutTicks: 1_200 };
    expect(EffectSpecSchema.parse(gain)).toEqual(gain);
    expect(EffectSpecSchema.parse({ ...legacyGain, gainDb: -60 })).toMatchObject({ gainDb: -60 });
    for (const fields of [
      { fadeInTicks: -1 },
      { fadeOutTicks: 1.5 },
      { gainDb: Infinity },
      { gainDb: NaN },
    ])
      expect(EffectSpecSchema.safeParse({ ...gain, ...fields }).success).toBe(false);
  });

  it('磁盘与内存作品使用相同的混音默认值，拒绝重复读音规则 ID', () => {
    const defaults = { duckingEnabled: true, duckingGainDb: NARRATION_DUCKING.gainDb };
    expect(WorkAudioMixConfigSchema.parse({})).toEqual(defaults);
    expect(WorkAudioMixConfigSchema.safeParse({ duckingGainDb: -25 }).success).toBe(false);
    expect(WorkAudioMixConfigSchema.safeParse({ duckingGainDb: 1 }).success).toBe(false);
    expect(effectiveDuckGainDb()).toBe(-10);
    expect(effectiveDuckGainDb(WorkAudioMixConfigSchema.parse({ duckingGainDb: -24 }))).toBe(-24);
    expect(effectiveDuckGainDb(WorkAudioMixConfigSchema.parse({ duckingEnabled: false }))).toBe(0);
    const configured = { ...work, audioMix: {}, pronunciationDict: [rule] };
    for (const schema of [WorkDocumentSchema, ProjectedWorkSchema]) {
      expect(schema.parse(configured)).toEqual({ ...configured, audioMix: defaults });
      expect(
        schema.safeParse({ ...configured, pronunciationDict: [rule, { ...rule, term: '新词' }] })
          .success,
      ).toBe(false);
    }
  });
});

it('四条音频编辑命令均可提案与执行，仅轨级静音独奏增益允许工作台直发', () => {
  const mixing = { type: 'set_audio_mix', audioMix: { duckingEnabled: false, duckingGainDb: -14 } };
  const trackAudio = { type: 'set_track_audio', trackId: 'voiceover', solo: true, gainDb: 1 };
  const dictionary = { type: 'set_pronunciation_dict', rules: [rule] };
  const playback = {
    type: 'set_media_playback',
    clipId: 'intro',
    takeId: 'media',
    playback: { mode: 'play', speed: 0.75, reverse: false, loop: true },
  };
  expect(WorkCommandSchema.parse(trackAudio)).toEqual(trackAudio);
  expect(DesktopRequestSchema.safeParse({ type: 'command', command: trackAudio }).success).toBe(
    true,
  );
  expect(ProposedCommandSchema.parse(trackAudio)).toEqual(trackAudio);
  for (const command of [mixing, dictionary, playback]) {
    expect(WorkCommandSchema.parse(command)).toEqual(command);
    expect(DesktopRequestSchema.safeParse({ type: 'command', command }).success).toBe(false);
    expect(ProposedCommandSchema.parse(command)).toEqual(command);
  }
  const reset = { type: playback.type, clipId: playback.clipId, takeId: playback.takeId };
  expect(WorkCommandSchema.parse(reset)).toEqual(reset);
  for (const command of [
    { ...trackAudio, gainDb: 13 },
    { ...mixing, audioMix: { duckingGainDb: -25 } },
    { ...dictionary, rules: [rule, rule] },
    { ...playback, playback: { ...playback.playback, speed: 0 } },
  ]) {
    expect(WorkCommandSchema.safeParse(command).success).toBe(false);
    expect(ProposedCommandSchema.safeParse(command).success).toBe(false);
  }
});

it('桌面窄桥接受语音档管理和录音', () => {
  const save = {
    type: 'save_speech_profile',
    profile,
    preserveSecret: true,
  } satisfies DesktopRequest;
  expect(DesktopRequestSchema.parse(save)).toEqual({
    ...save,
    profile: { ...profile, enabled: true },
  });
  const recording = {
    type: 'save_recorded_voice',
    wavBase64: 'UklGRg==',
    startTick: 1_200,
    clipId: 'intro',
    trackId: 'voiceover',
    text: '试录',
    autoAlign: true,
  };
  for (const request of [
    { type: 'delete_speech_profile', profileId: profile.id },
    { type: 'set_active_speech_profile', profileId: profile.id },
    { type: 'set_active_speech_profile', profileId: null },
    recording,
  ])
    expect(DesktopRequestSchema.parse(request)).toEqual(request);
  for (const request of [
    { ...recording, startTick: -1 },
    { ...recording, wavBase64: '' },
  ])
    expect(DesktopRequestSchema.safeParse(request).success).toBe(false);
});

it('旧作品、全局配置、快照及导演配音入口仍能解析原字段', () => {
  const legacyDocument = {
    schemaVersion: 1,
    metadata: work.metadata,
    aspectRatio: work.aspectRatio,
    fps: work.fps,
    visualTheme: work.visualTheme,
    tracks: [{ ...legacyTrack, clips: [{ ...clip, effects: [legacyGain] }] }],
    transitions: [],
    annotations: [],
    assets: [asset],
  };
  expect(WorkDocumentSchema.parse(JSON.parse(JSON.stringify(legacyDocument)))).toEqual(
    legacyDocument,
  );

  const legacyConfig = {
    uiTheme: 'system',
    plugins: { mcp_speech: { enabled: true, settings: { voice: 'demo' } } },
    ffmpegPath: '/tmp/synthetic-ffmpeg',
  };
  expect(AppConfigSchema.parse(JSON.parse(JSON.stringify(legacyConfig)))).toMatchObject({
    ...legacyConfig,
    speechProfiles: [],
    activeSpeechProfileId: null,
  });
  expect(WorkbenchSnapshotSchema.parse(emptySnapshot)).toMatchObject({
    speechProfiles: [],
    activeSpeechProfileId: null,
  });
  const acp = VideoToolSchemas.propose_narration.input;
  const legacyAcp = {
    mode: 'synthesize',
    clipIds: ['intro'],
    text: '试录',
    voice: 'demo',
    takeLabel: '新版本',
    summary: '配音',
  };
  expect(acp.parse(legacyAcp)).toEqual(legacyAcp);
  const configuredAcp = { ...legacyAcp, profileId: profile.id, speed: 2, retimeStrategy: 'ripple' };
  expect(acp.parse(configuredAcp)).toEqual(configuredAcp);
  expect(acp.safeParse({ ...configuredAcp, speed: 0.49 }).success).toBe(false);
});

it('旁白取段只允许关联原声的候选，兼容历史配音和纯字幕', () => {
  const silent = { kind: 'narration', text: '口播', words: [] };
  const recorded = { ...silent, assetId: 'voice' };
  const sourceRange = { startTick: 100, endTick: 200 };
  for (const payload of [silent, recorded, { ...recorded, sourceRange }])
    expect(NarrationPayloadSchema.parse(payload)).toEqual(payload);
  expect(() => NarrationPayloadSchema.parse({ ...silent, sourceRange })).toThrow('必须关联录音');
});
