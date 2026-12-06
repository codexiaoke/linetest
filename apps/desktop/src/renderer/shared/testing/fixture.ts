import {
  ClipSchema,
  DEFAULT_WORK_VISUAL_THEME,
  WorkbenchSnapshotSchema,
  type WorkbenchSnapshot,
} from '@linetest/contracts';

/** 从公开契约构造只读合成快照，供各层独立测试。 */
export function fixture(
  status: 'empty' | 'base' | 'preview',
  theme: 'dark' | 'light' = 'dark',
): WorkbenchSnapshot {
  const clip = ClipSchema.parse({
    id: 'intro',
    title: '说明卡',
    range: { startTick: 0, endTick: 240000 },
    activeTakeId: 'intro-a',
    takes: [
      {
        id: 'intro-a',
        label: '候选 A',
        payload: {
          kind: 'primitive_scene',
          objects: [
            { id: 'intro-object', kind: 'callout_card', title: '关键步骤', body: '在这里写下要点' },
          ],
          actions: [],
        },
      },
    ],
    locks: { locked: false, elementIds: [] },
  });
  clip.takes.push({
    payload: { kind: 'narration', text: '备用旁白', words: [] },
    id: 'take-b',
    label: '候选 B',
  });
  clip.provenance.push({
    id: 'source',
    source: { kind: 'code', file: 'demo.ts', startLine: 2, endLine: 4 },
    licenseStatus: 'owned',
  });
  clip.locks.elementIds = ['intro-object'];
  const work = {
    schemaVersion: 1,
    metadata: { id: 'example', title: '队列演示' },
    aspectRatio: '16:9',
    fps: { numerator: 24000, denominator: 1001 },
    visualTheme: DEFAULT_WORK_VISUAL_THEME,
    tracks: ['main', 'overlay', 'cue', 'voice', 'audio'].map((kind) => ({
      id: kind,
      kind,
      title: kind,
      clips: kind === 'main' ? [clip] : [],
    })),
    transitions: [],
    assets: [],
    annotations: [],
  };
  const timeline = {
    clips: [{ clipId: clip.id, trackId: 'main', range: clip.range, startFrame: 0, endFrame: 96 }],
    unresolved: [],
  };
  const card = {
    cardId: 'edit',
    summary: '移动开场',
    status: 'pending',
    commands: [
      { type: 'move_clip', clipId: 'intro', trackId: 'overlay', startTick: 2400 },
      {
        type: 'add_effect',
        clipId: 'intro',
        effect: {
          id: 'pointer',
          kind: 'cursor',
          smoothing: 0.5,
          showClicks: true,
          range: { startTick: 0, endTick: 1200 },
        },
      },
    ],
    tunableParams: [
      {
        kind: 'enum',
        id: 'target',
        label: '目标轨道',
        options: ['main', 'overlay'],
        value: 'overlay',
        commandIndex: 0,
        fieldPath: ['trackId'],
      },
      {
        kind: 'toggle',
        id: 'clicks',
        label: '显示点击',
        value: true,
        commandIndex: 1,
        fieldPath: ['effect', 'showClicks'],
      },
      {
        kind: 'slider',
        id: 'time',
        label: '入点',
        min: 0,
        max: 6000,
        step: 1,
        value: 2400,
        commandIndex: 0,
        fieldPath: ['startTick'],
      },
    ],
  };
  return WorkbenchSnapshotSchema.parse({
    view:
      status === 'empty'
        ? { status }
        : {
            status,
            workDirectory: '/synthetic/lesson',
            work,
            timeline,
            ...(status === 'preview' ? { cardId: 'edit' } : {}),
          },
    snapshots: [],
    undoCount: 0,
    redoCount: 0,
    jobs: [],
    uiTheme: theme,
    session: {
      connection: { status: 'disconnected' },
      configOptions: [],
      messages:
        status === 'empty'
          ? []
          : [
              {
                id: 'reply',
                role: 'agent',
                items: [
                  { kind: 'text', text: '请确认开场修改' },
                  { kind: 'thought', text: '检查镜头' },
                  { kind: 'modification', card },
                  {
                    kind: 'modification',
                    card: { ...card, cardId: 'blocked', status: 'blocked_by_lock' },
                  },
                  {
                    kind: 'permission',
                    requestId: 'perm',
                    description: '读取文件\nassets/sample.png',
                    response: { status: 'pending' },
                    options: [{ id: 'once', label: '允许一次' }],
                  },
                  {
                    kind: 'clarification',
                    requestId: 'form',
                    status: 'pending',
                    prompt: '选择讲解方式',
                    fields: [
                      { id: 'note', label: '备注', kind: 'text', required: false },
                      {
                        id: 'speed',
                        label: '速度',
                        kind: 'single_choice',
                        required: true,
                        options: [{ id: 'normal', label: '常速' }],
                      },
                      {
                        id: 'targets',
                        label: '对象',
                        kind: 'multiple_choice',
                        required: true,
                        options: [{ id: 'first', label: '首项' }],
                      },
                    ],
                  },
                ],
              },
            ],
    },
  });
}
