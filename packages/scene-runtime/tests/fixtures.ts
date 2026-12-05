import {
  ClipSchema,
  ProjectedWorkSchema,
  type Clip,
  type ClipPayload,
  type ResolvedTimeline,
  type Track,
  type SemanticAction,
} from '@linetest/contracts';
export const wide = { widthPx: 1920, heightPx: 1080, aspectRatio: '16:9' } as const;
export const tall = { widthPx: 1080, heightPx: 1920, aspectRatio: '9:16' } as const;
export const theme = {
  background: '#132034',
  foreground: '#fefefa',
  accent: '#39abd1',
  fontFamily: 'Synthetic Font',
};
export function clip(
  id: string,
  payload: ClipPayload,
  startTick = 0,
  endTick = 240000,
  extra: Partial<Clip> = {},
): Clip {
  return ClipSchema.parse({
    id,
    title: id,
    range: { startTick, endTick },
    takes: [{ id: 'a', label: '采用', payload }],
    activeTakeId: 'a',
    ...extra,
  });
}
export function track(kind: Track['kind'], ...clips: Clip[]): Track {
  return { id: kind, title: kind, kind, clips };
}
export function workFor(...tracks: Track[]) {
  return ProjectedWorkSchema.parse({
    schemaVersion: 1,
    metadata: { id: 'lesson', title: '合成作品' },
    aspectRatio: '16:9',
    fps: { numerator: 30, denominator: 1 },
    visualTheme: theme,
    tracks,
    transitions: [],
    annotations: [],
    assets: [
      {
        id: 'video',
        sha256: 'a'.repeat(64),
        kind: 'video',
        location: { kind: 'archived', path: 'assets/test.mp4' },
        licenseStatus: 'owned',
      },
    ],
  });
}
export function timelineFor(work: ReturnType<typeof workFor>): ResolvedTimeline {
  const first = (t: number) =>
    t === 0 ? 0 : Math.floor(((t - 1) * work.fps.numerator) / (60000 * work.fps.denominator)) + 1;
  return {
    clips: work.tracks.flatMap((t) =>
      t.clips.map((c) => ({
        trackId: t.id,
        clipId: c.id,
        range: c.range,
        startFrame: first(c.range.startTick),
        endFrame: first(c.range.endTick),
      })),
    ),
    unresolved: [],
  };
}
export function action(
  targetId: string,
  kind: SemanticAction['kind'],
  params: SemanticAction['params'] = {},
  atTick = 0,
): SemanticAction {
  return { id: kind + targetId, targetId, kind, params, timing: { atTick }, durationTicks: 24000 };
}
export function compositeWork() {
  const a = clip(
    'first',
    {
      kind: 'primitive_scene',
      objects: [
        {
          kind: 'code_stepper',
          id: 'code',
          morphId: 'shared',
          steps: ['let value = 2', 'const first = 3\nlet value = first'],
          language: 'typescript',
        },
        {
          kind: 'diagram_graph',
          id: 'graph',
          nodes: [
            { id: 'n', label: '缓存' },
            { id: 'm', label: '存储' },
          ],
          edges: [{ id: 'edge', from: 'n', to: 'm', label: '写入' }],
        },
        { kind: 'terminal_box', id: 'terminal', lines: ['pnpm test', 'ready'] },
        {
          kind: 'matrix_grid',
          id: 'matrix',
          cells: [
            [1, 2],
            [3, 4],
          ],
        },
        { kind: 'math_formula', id: 'formula', latex: '\\frac{x^2}{2}' },
        {
          kind: 'queue_track',
          id: 'queue',
          items: [
            { id: 'a', label: '甲' },
            { id: 'b', label: '乙' },
          ],
        },
        { kind: 'callout_card', id: 'card', title: '原理', body: '缓存' },
      ],
      actions: [
        action('code', 'step', {}, 84000),
        action('terminal', 'step'),
        action('matrix', 'fill', { row: 0, column: 1 }),
        action('queue', 'enqueue', { itemId: 'b' }),
        action('card', 'compare'),
        action('card', 'count', { from: 2, to: 10 }),
        action('graph', 'connect', { edgeId: 'edge' }),
        action('graph', 'decompose'),
        {
          ...action('matrix', 'highlight'),
          timing: { anchor: { targetClipId: 'voice', cueId: 'word-b', offsetTicks: 0 } },
        },
      ],
    },
    0,
    120000,
    {
      aspectOverrides: { '9:16': { width: 0.8, y: 0.04 } },
      effects: [
        {
          id: 'z',
          kind: 'zoom',
          scale: 1.3,
          region: { x: 0.1, y: 0.1, width: 0.5, height: 0.4 },
          range: { startTick: 0, endTick: 120000 },
        },
        {
          id: 'pen',
          kind: 'annotation',
          shape: 'circle',
          targetElementId: 'code',
          region: { x: 0, y: 0, width: 1, height: 1 },
          range: { startTick: 0, endTick: 120000 },
        },
        {
          id: 'c',
          kind: 'cursor',
          showClicks: true,
          smoothing: 0.9,
          range: { startTick: 0, endTick: 120000 },
        },
      ],
    },
  );
  const b = clip(
    'next',
    {
      kind: 'primitive_scene',
      objects: [
        {
          kind: 'callout_card',
          id: 'continuation',
          morphId: 'shared',
          title: '下一步',
          body: '展开',
        },
      ],
      actions: [],
    },
    120000,
    240000,
  );
  const v = clip('voice', {
    kind: 'narration',
    text: '入队，继续。',
    words: [
      { id: 'word-a', text: '入队', startTick: 0, endTick: 10000 },
      { id: 'word-b', text: '继续', startTick: 20000, endTick: 100000 },
    ],
  });
  const w = workFor(track('voice', v), track('main', a, b));
  w.transitions = [
    {
      id: 'm',
      kind: 'semantic_morph',
      durationTicks: 48000,
      fromClipId: 'first',
      toClipId: 'next',
    },
  ];
  return w;
}
