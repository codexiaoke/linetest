import { expect, it } from 'vitest';
import {
  normalizeTranscriptText,
  TalkingHeadPreviewOptionsSchema,
  TalkingHeadPreviewSchema,
  AssetAnalysisStatusSchema,
  AssetUnderstandingSchema,
  AssetUnderstandingDetailSchema,
  CleanTranscriptSegmentSchema,
  VisualNoteSchema,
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
      VideoToolSchemas.inspect_media.input.safeParse({ assetId: 'a', framesAtSec: times }).success,
    ).toBe(false);
  expect(VideoToolSchemas.inspect_media.input.parse({ query: '台词' }).limit).toBe(20);
  expect(
    VideoToolSchemas.inspect_media.input.safeParse({ query: '台词', limit: 101 }).success,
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

it('文字精剪选项与预览投影各自校验边界', () => {
  const options = {
    selectedSegmentIndices: [1, 0],
    trimLongPauses: false,
    keepPauseTicks: 0,
    maxPauseTicks: 0,
    removeFillers: false,
    jumpCutPunchIn: true,
    punchInScale: 1.12,
  };
  expect(TalkingHeadPreviewOptionsSchema.parse(options)).toEqual(options);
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

it('图片无镜头和音轨，允许整图尺寸、构图和结构化场记，详情保留相同字段', () => {
  const visualNote = VisualNoteSchema.parse({
    summary: '  海报  ',
    subjects: ['人物'],
    action: '抬头',
    visibleText: '标题',
    suggestedRole: 'evidence',
  });
  expect(visualNote.summary).toBe('海报');
  const fields = {
    imageSize: { widthPx: 640, heightPx: 480 },
    composition: { faceCount: 0, faces: [], subjects: [], text: [], emptyArea: null },
    visualNote,
    shots: [],
    transcript: { status: 'no_audio' },
  };
  const image = { ...result, kind: 'image', keyframes: [], ...fields };
  expect(AssetUnderstandingSchema.parse(image)).toEqual(image);
  expect(AssetUnderstandingDetailSchema.parse(fields)).toEqual(fields);
  expect(
    AssetUnderstandingSchema.safeParse({ ...image, transcript: { status: 'not_applicable' } })
      .success,
  ).toBe(true);
  for (const invalid of [
    { kind: 'video' },
    { imageSize: { widthPx: 0, heightPx: 480 } },
    { shots: result.shots, keyframes: result.keyframes },
    { transcript: { status: 'not_configured' } },
    {
      audio: {
        hasAudio: true,
        silences: [],
        integratedLoudnessLufs: -12,
        loudnessRangeLu: 2,
        truePeakDbtp: -2,
      },
      transcript: { status: 'not_applicable' },
    },
  ])
    expect(AssetUnderstandingSchema.safeParse({ ...image, ...invalid }).success).toBe(false);
  for (const invalid of [
    { summary: ' ' },
    { summary: 'a'.repeat(401) },
    { subjects: ['a'.repeat(49)] },
    { subjects: Array(13).fill('猫') },
    { action: 'a'.repeat(201) },
    { visibleText: 't'.repeat(401) },
    { suggestedRole: 'other' },
    { file: 'private' },
  ])
    expect(VisualNoteSchema.safeParse({ ...visualNote, ...invalid }).success).toBe(false);
});

it('镜头可用区间只能落在所属镜头内，区间和干净句段有序、不重叠且非空', () => {
  const first = { startTick: 60000, endTick: 90000 };
  const last = { startTick: 90000, endTick: 120000 };
  const shots = [
    result.shots[0],
    { ...result.shots[1], usableRanges: [first, last], visualNote: { summary: '街景' } },
  ];
  const cleanSegments = [first, last].map((range) => ({ ...range, text: '口播' }));
  const fields = { shots, cleanSegments, transcript: result.transcript };
  expect(AssetUnderstandingSchema.parse({ ...result, ...fields })).toMatchObject(fields);
  expect(AssetUnderstandingDetailSchema.parse(fields)).toEqual(fields);
  for (const ranges of [
    [last, first],
    [first, first],
    [{ ...first, startTick: 59999 }],
    [{ ...last, endTick: 120001 }],
    [{ ...first, endTick: 60000 }],
  ]) {
    const invalid = { ...fields, shots: [shots[0], { ...shots[1], usableRanges: ranges }] };
    expect(AssetUnderstandingSchema.safeParse({ ...result, ...invalid }).success).toBe(false);
    expect(AssetUnderstandingDetailSchema.safeParse(invalid).success).toBe(false);
  }
  expect(CleanTranscriptSegmentSchema.safeParse({ ...first, text: ' ' }).success).toBe(false);
  for (const segments of [
    [...cleanSegments].reverse(),
    [cleanSegments[0], cleanSegments[0]],
    [{ ...first, endTick: 60000, text: '错' }],
    [{ ...last, endTick: 120001, text: '超时' }],
  ])
    expect(AssetUnderstandingSchema.safeParse({ ...result, cleanSegments: segments }).success).toBe(
      false,
    );
});

it('素材检查、场记和导入共用入口，拒绝无目标请求与非法来源', () => {
  const { input } = VideoToolSchemas.inspect_media;
  const visualNote = { summary: ' 海面 ', suggestedRole: 'b_roll' };
  const args = {
    assetId: 'a',
    retryAnalysis: true,
    framesAtSec: [0, 0.75],
    includeWords: true,
    includeContactSheet: true,
    visualNote: { ...visualNote, debug: 1 },
    shotNotes: { 0: visualNote },
  };
  const trimmed = { ...visualNote, summary: '海面' };
  expect(input.parse({ ...args, noise: true })).toEqual({
    ...args,
    visualNote: trimmed,
    shotNotes: { 0: trimmed },
    limit: 20,
  });
  const file = { folderId: 'folder', relativePath: '资料/脚本.md' };
  expect(input.parse(file)).toMatchObject(file);
  for (const importFrom of [
    { source: 'local', ...file },
    { source: 'plugin', pluginId: 'p', itemId: 'i' },
    { source: 'generate', prompt: '晚霞' },
  ])
    expect(input.parse({ importFrom: { ...importFrom, debug: 1 } })).toEqual({
      importFrom,
      limit: 20,
    });
  for (const bad of [
    {},
    { assetId: ' ' },
    { folderId: 'f' },
    { query: ' ' },
    { ...args, retryAnalysis: 1 },
    { ...args, framesAtSec: [Infinity] },
    { ...args, visualNote: { summary: ' ' } },
    { importFrom: { source: 'plugin', pluginId: 'p' } },
    { importFrom: { source: 'generate', prompt: ' ' } },
  ])
    expect(input.safeParse(bad).success).toBe(false);
});

it('素材回执保留静态构图、秒级可用区间、干净句段和场记，搜索及导入不暴露外部目录', () => {
  const { output } = VideoToolSchemas.inspect_media;
  const visualNote = { summary: '海面' };
  const range = { inSec: 0.25, outSec: 0.75 };
  const shot = { ...result.shots[0], startSec: 0, endSec: 1, usableRangesSec: [range], visualNote };
  const analysis = {
    status: 'done',
    progress: 1,
    shotCount: 1,
    transcriptStatus: 'done',
    segmentCount: 1,
  };
  const details = {
    assetId: 'a',
    analysis,
    durationSec: 1,
    durationTicks: 60000,
    shots: [shot],
    visualNote,
    cleanSegments: [{ ...range, text: '海浪' }],
  };
  expect(output.parse(details)).toEqual(details);
  const image = {
    assetId: 'b',
    analysis,
    composition: { faceCount: 0, subjects: [], text: [], emptyArea: null },
    imageSize: { width: 320, height: 240 },
  };
  expect(output.parse(image)).toEqual(image);
  expect(
    output.safeParse({
      ...details,
      shots: [{ ...shot, usableRangesSec: [{ inSec: 1, outSec: 0.75 }] }],
    }).success,
  ).toBe(false);
  const match = { assetId: 'a', ...range, text: '海浪', externalFileName: '海.mp4' };
  const search = {
    transcribed: 1,
    total: 1,
    coverage: '全部',
    matches: [match, { ...match, matchKind: 'visual_note', shotIndex: 0 }],
  };
  expect(output.parse(search)).toMatchObject({
    matches: [{ matchKind: 'transcript' }, { matchKind: 'visual_note', shotIndex: 0 }],
  });
  const imported = {
    assetId: 'a',
    kind: 'video',
    durationSec: 1.5,
    deduplicated: false,
    path: 'assets/海.mp4',
  };
  expect(output.parse(imported)).toEqual(imported);
  for (const bad of [
    { ...imported, path: '/tmp/海.mp4' },
    { ...search, matches: [{ ...match, externalFileName: 'folder/海.mp4' }] },
  ])
    expect(output.safeParse(bad).success).toBe(false);
});
