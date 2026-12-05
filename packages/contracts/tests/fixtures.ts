import { ClipSchema, WorkDocumentSchema, type ClipPayload } from '../src/index.js';

// 全部素材、路径及文本均为合成数据，测试不访问任何作品目录。
export const asset = {
  id: 'voice',
  kind: 'audio',
  sha256: 'a'.repeat(64),
  location: { kind: 'archived', path: 'assets/旁白.wav' },
  licenseStatus: 'owned',
} as const;
export const narration = {
  kind: 'narration',
  text: '入队',
  words: [{ id: 'verb', text: '入队', startTick: 0, endTick: 6000 }],
} as const;
export const clip = ClipSchema.parse({
  id: 'intro',
  title: '缓存入队',
  range: { startTick: 600, endTick: 6600 },
  takes: [{ id: 'a', label: '录音', payload: { ...narration, assetId: 'voice' } }],
  activeTakeId: 'a',
});
export const work = WorkDocumentSchema.parse({
  schemaVersion: 1,
  metadata: { id: 'lesson', title: '缓存' },
  aspectRatio: '16:9',
  fps: { numerator: 24000, denominator: 1001 },
  visualTheme: {
    background: '#ffffff',
    foreground: '#112233',
    accent: '#0099aa',
    fontFamily: '演示字体',
  },
  tracks: [{ id: 'voiceover', title: '旁白', kind: 'voice', clips: [clip] }],
  transitions: [],
  annotations: [],
  assets: [asset],
});
export const staged = {
  kind: 'custom_scene',
  path: 'scenes/.staging/镜头.take-b.tsx',
  props: { count: 2 },
} satisfies ClipPayload;
export const move = {
  type: 'move_clip',
  clipId: 'intro',
  trackId: 'voiceover',
  startTick: 600,
} as const;
export const card = {
  cardId: 'proposal',
  summary: '微调入点',
  status: 'pending',
  commands: [move],
  tunableParams: [
    {
      kind: 'slider',
      id: 'start',
      label: '入点',
      commandIndex: 0,
      fieldPath: ['startTick'],
      min: 0,
      max: 800,
      step: 1,
      value: 600,
    },
  ],
};
export const emptySnapshot = {
  view: { status: 'empty' },
  undoCount: 0,
  redoCount: 0,
  uiTheme: 'dark',
  jobs: [],
  session: { connection: { status: 'disconnected' }, messages: [], configOptions: [] },
};
