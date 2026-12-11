import { expect, it } from 'vitest';
import {
  normalizeTranscriptText,
  TalkingHeadPreviewOptionsSchema,
  TalkingHeadPreviewSchema,
  AssetAnalysisStatusSchema,
  AssetUnderstandingSchema,
  AudioAnalysisResultSchema,
  DesktopRequestSchema,
  VideoToolSchemas,
  WorkbenchSnapshotSchema,
} from '../src/index.js';
import { emptySnapshot } from './fixtures.js';

const result = {
  analyzerRevision: 1,
  sha256: 'a'.repeat(64),
  kind: 'video',
  durationTicks: 120000,
  analyzedAt: '2026-01-01T00:00:00.000Z',
  audio: { hasAudio: false },
  transcript: { status: 'no_audio' },
  shots: [
    { index: 0, startTick: 0, endTick: 60000, score: 0 },
    { index: 1, startTick: 60000, endTick: 120000, score: 23 },
  ],
  keyframes: [
    { shotIndex: 0, tick: 30000, sha256: 'b'.repeat(64), file: 'keyframes/shot-0000.jpg' },
    { shotIndex: 1, tick: 90000, sha256: 'c'.repeat(64), file: 'keyframes/shot-0001.jpg' },
  ],
};
it('理解缓存必须连续覆盖原片，每张代表帧对应镜头内刻度与安全文件名', () => {
  expect(AssetUnderstandingSchema.parse(result)).toEqual(result);
  const [first, last] = result.shots;
  for (const invalid of [
    { sha256: 'a' },
    { kind: 'audio' },
    { durationTicks: 90000 },
    { transcript: { status: 'awaiting_consent' } },
    { shots: [{ ...first, score: 2 }, last] },
    { shots: [first, { ...last, startTick: 61000 }] },
    { shots: [first, { ...last, index: 2 }] },
    { keyframes: [] },
    { keyframes: [result.keyframes[0], { ...result.keyframes[1], tick: 120000 }] },
    { keyframes: [result.keyframes[0], { ...result.keyframes[1], file: '../private.jpg' }] },
  ]) {
    expect(AssetUnderstandingSchema.safeParse({ ...result, ...invalid }).success).toBe(false);
  }
});
it('静音区间严格升序，纯数字静音的负无穷峰值可无损保存到 JSON', () => {
  const audio = {
    hasAudio: true,
    silences: [{ startTick: 0, endTick: 90000 }],
    integratedLoudnessLufs: -70,
    loudnessRangeLu: 0,
    truePeakDbtp: -Infinity,
  };
  expect(AudioAnalysisResultSchema.parse(audio)).toEqual(audio);
  expect(
    AudioAnalysisResultSchema.safeParse({
      ...audio,
      silences: [...audio.silences, ...audio.silences],
    }).success,
  ).toBe(false);
  const stored = {
    ...result,
    audio: { ...audio, truePeakDbtp: '-Infinity' },
    transcript: { status: 'not_configured' },
  };
  expect(AssetUnderstandingSchema.parse(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
});
it('旧快照缺省空进度，失败需提供原因，素材请求与数量边界严格校验', () => {
  expect(WorkbenchSnapshotSchema.parse(emptySnapshot).assetAnalysis).toEqual({});
  const state = { status: 'running', stage: 'shots', progress: 0.2, shotCount: 0, segmentCount: 0 };
  expect(AssetAnalysisStatusSchema.parse(state)).toEqual(state);
  for (const patch of [
    { stage: undefined },
    { progress: 1.5 },
    { status: 'failed' },
    { status: 'done' },
    { segmentCount: -1 },
  ])
    expect(AssetAnalysisStatusSchema.safeParse({ ...state, ...patch }).success).toBe(false);
  for (const type of ['transcribe_asset', 'retry_asset_analysis'])
    expect(DesktopRequestSchema.parse({ type, assetId: 'a' })).toEqual({ type, assetId: 'a' });
  for (const times of [[], [-1], Array(9).fill(0)])
    expect(
      VideoToolSchemas.inspect_asset.input.safeParse({ assetId: 'a', frameAtSec: times }).success,
    ).toBe(false);
  expect(VideoToolSchemas.search_assets.input.parse({ query: '台词' }).limit).toBe(20);
  expect(
    VideoToolSchemas.search_assets.input.safeParse({ query: '台词', limit: 101 }).success,
  ).toBe(false);
});

it('已完成素材可单独转写，口播录音可标明无需转写', () => {
  for (const transcriptStatus of ['transcribing', 'not_applicable']) {
    expect(
      AssetAnalysisStatusSchema.safeParse({
        status: 'done',
        stage: 'transcript',
        progress: 1,
        shotCount: 1,
        segmentCount: 0,
        transcriptStatus,
      }).success,
    ).toBe(true);
  }
});

it('台词搜索统一全半角、大小写、空白与标点，保留无点小写 i 的区别', () => {
  expect(normalizeTranscriptText(' Ｓtraße； ΟΣ？')).toBe(normalizeTranscriptText('STRASSE ος'));
  expect(normalizeTranscriptText(' 小孔， 成像！')).toBe('小孔成像');
  expect(normalizeTranscriptText('ı')).not.toBe(normalizeTranscriptText('I'));
});

it('文字精剪选项、直接编辑与预览投影各自校验边界', () => {
  const options = {
    selectedSegmentIndices: [1, 0],
    trimLongPauses: false,
    keepPauseTicks: 0,
    maxPauseTicks: 0,
    removeFillers: false,
    jumpCutPunchIn: true,
    punchInScale: 1.12,
  };
  const request = {
    type: 'apply_talking_head_cut',
    assetId: '采访',
    ...options,
    subtitleStyle: 'cinema',
    startTick: 0,
    mainTrackId: 'main',
    voiceTrackId: 'voice',
  };
  expect(TalkingHeadPreviewOptionsSchema.parse(options)).toEqual(options);
  expect(DesktopRequestSchema.parse(request)).toEqual(request);
  for (const invalid of [
    { selectedSegmentIndices: [-1] },
    { punchInScale: 1.4 },
    { keepPauseTicks: 1 },
    { maxPauseTicks: 0.5 },
    { file: '/private' },
  ]) {
    expect(TalkingHeadPreviewOptionsSchema.safeParse({ ...options, ...invalid }).success).toBe(
      false,
    );
    expect(DesktopRequestSchema.safeParse({ ...request, ...invalid }).success).toBe(false);
  }
  const sentence = {
    segmentIndex: 0,
    sourceRange: { startTick: 0, endTick: 3000 },
    text: '嗯',
    selected: true,
    kept: false,
    removedRanges: [{ startTick: 0, endTick: 3000, reason: 'filler' }],
  };
  const preview = {
    sentences: [sentence],
    keptSegmentCount: 0,
    removedPauseCount: 0,
    removedFillerCount: 1,
    removedRepeatCount: 0,
    punchInCount: 0,
    originalDurationTicks: 3000,
    editedDurationTicks: 0,
    savedDurationTicks: 3000,
    wordLevelAvailable: true,
  };
  expect(TalkingHeadPreviewSchema.parse(preview)).toEqual(preview);
  for (const invalid of [
    { bytes: new Uint8Array(4) },
    { sentences: [{ ...sentence, file: '/private' }] },
    {
      sentences: [
        { ...sentence, removedRanges: [{ reason: 'unknown', startTick: 0, endTick: 1 }] },
      ],
    },
  ])
    expect(TalkingHeadPreviewSchema.safeParse({ ...preview, ...invalid }).success).toBe(false);
});

it('一版音频缓存可省略拍点；拍速和至少四个非负递增整数拍点必须成组出现', () => {
  const audio = {
    hasAudio: true,
    silences: [],
    integratedLoudnessLufs: -20,
    loudnessRangeLu: 5,
    truePeakDbtp: -12,
  };
  const beats = [0, 30_000, 60_000, 90_000];
  const check = (fields: object, valid: boolean) => {
    const record = { ...audio, ...fields };
    expect(AudioAnalysisResultSchema.safeParse(record).success).toBe(valid);
    const stored = {
      ...result,
      kind: 'audio',
      shots: [],
      keyframes: [],
      audio: record,
      transcript: { status: 'not_configured' },
    };
    expect(AssetUnderstandingSchema.safeParse(JSON.parse(JSON.stringify(stored))).success).toBe(
      valid,
    );
  };
  check({}, true);
  check({ bpm: 120, beats }, true);
  for (const invalid of [
    { bpm: 120 },
    { beats },
    { bpm: 59, beats },
    { bpm: 181, beats },
    { bpm: 120, beats: beats.slice(1) },
    { bpm: 120, beats: [-1, 0, 1, 2] },
    { bpm: 120, beats: [0, 1, 1, 2] },
    { bpm: 120, beats: [0, 2, 1, 3] },
    { bpm: 120, beats: [0, 1.5, 3, 4] },
  ])
    check(invalid, false);
});
