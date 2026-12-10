import {
  ProposedCommandSchema,
  TICKS_PER_SECOND,
  type ProposedCommand,
  type TransitionSpec,
  type WorkDocument,
} from '@linetest/contracts';
import { describe, expect, it } from 'vitest';
import {
  createModificationCard,
  executeWorkCommand,
  MIN_MAIN_CLIP_DURATION_TICKS,
  planNarrationRetime,
  planVisualSyncToNarration,
  resolveTimeline,
  WorkHistoryEngine,
} from '../src/index.js';
import { clip, primitive, track, work } from './fixtures.js';

const shot = (id: string, startTick: number, endTick = startTick + 100) => ({
  ...clip(id, startTick, primitive),
  range: { startTick, endTick },
  cues: [{ id: 'cue', label: '参考点', atTick: 0 }],
});

const trim = (clipId: string, startTick: number, endTick: number) =>
  ({ type: 'trim_clip', clipId, range: { startTick, endTick } }) as const;
const move = (clipId: string, trackId: string, startTick: number) =>
  ({ type: 'move_clip', clipId, trackId, startTick }) as const;

function visualRanges(doc: WorkDocument) {
  const mainTracks = new Set(doc.tracks.filter(({ kind }) => kind === 'main').map(({ id }) => id));
  const visuals = resolveTimeline(doc).clips.filter(({ trackId }) => mainTracks.has(trackId));
  for (const trackId of mainTracks) {
    let previousEndTick = 0;
    for (const { range } of visuals.filter((item) => item.trackId === trackId).sort(byStartTick)) {
      expect(range.startTick).toBeGreaterThanOrEqual(previousEndTick);
      previousEndTick = range.endTick;
    }
  }
  return Object.fromEntries(
    visuals.map(({ clipId, range }) => [clipId, [range.startTick, range.endTick]]),
  );
}

function byStartTick(a: { range: { startTick: number } }, b: typeof a) {
  return a.range.startTick - b.range.startTick;
}

function executeCommands(doc: WorkDocument, commands: readonly ProposedCommand[]) {
  return commands.reduce((draft, command) => {
    const next = executeWorkCommand(draft, ProposedCommandSchema.parse(command), {
      source: 'agent',
    });
    visualRanges(next);
    return next;
  }, doc);
}

describe('批量配音后的主画排时', () => {
  const opening = shot('opening', 0);
  const middle = shot('middle', 120);
  const ending = shot('ending', 260);
  const primaryVoice = clip('one', 0);
  const initial = work(
    track('picture', 'main', ending, opening, middle),
    track('voice', 'voice', primaryVoice),
  );

  it('从右往左让位，延长首幕后保持原间距，两份快照均不修改', () => {
    const voiced = executeWorkCommand(initial, trim('one', 0, 160));
    const beforeSnapshot = structuredClone(initial);
    const voicedSnapshot = structuredClone(voiced);
    const plan = planVisualSyncToNarration(initial, voiced, ['one']);

    expect(plan).toEqual({
      commands: [
        move('ending', 'picture', 320),
        move('middle', 'picture', 180),
        trim('opening', 0, 160),
      ],
      extendedMainClipIds: ['opening'],
      shrunkMainClipIds: [],
      blockedByLockedClipIds: [],
    });
    const result = executeCommands(voiced, plan.commands);
    expect(visualRanges(result)).toEqual({
      opening: [0, 160],
      middle: [180, 280],
      ending: [320, 420],
    });
    expect(initial).toStrictEqual(beforeSnapshot);
    expect(voiced).toStrictEqual(voicedSnapshot);
  });

  const dissolve = (fromClipId: string, toClipId: string): TransitionSpec => ({
    id: `${fromClipId}-${toClipId}`,
    fromClipId,
    toClipId,
    kind: 'fade',
    durationTicks: 20,
  });
  const overlapping = {
    ...work(
      track('picture', 'main', opening, shot('middle', 80), shot('ending', 160)),
      track('voice', 'voice', primaryVoice),
    ),
    transitions: [dissolve('opening', 'middle'), dissolve('middle', 'ending')],
  };

  it('顺延后既有叠化仍保留原重叠量，整批命令可作为修改卡接受', () => {
    const audioEdit = trim('one', 0, 160);
    const voiced = executeWorkCommand(overlapping, audioEdit);
    const plan = planVisualSyncToNarration(overlapping, voiced);
    expect(plan).toEqual({
      commands: [
        move('ending', 'picture', 220),
        move('middle', 'picture', 140),
        trim('opening', 0, 160),
      ],
      extendedMainClipIds: ['opening'],
      shrunkMainClipIds: [],
      blockedByLockedClipIds: [],
    });
    const card = createModificationCard(overlapping, 'sync-dissolves', {
      summary: '配音对齐并保留叠化',
      commands: [audioEdit, ...plan.commands],
      tunableParams: [],
      stagingScenePaths: [],
    });
    const { baseWork } = new WorkHistoryEngine(overlapping).acceptCard(card);
    const ranges = resolveTimeline(baseWork)
      .clips.filter(({ trackId }) => trackId === 'picture')
      .map(({ range: { startTick, endTick } }) => [startTick, endTick]);
    expect(ranges).toEqual([
      [0, 160],
      [140, 240],
      [220, 320],
    ]);
    expect(baseWork.transitions).toEqual(overlapping.transitions);
  });

  it('定稿镜头阻挡转场顺延时不返回部分画面编辑', () => {
    const before = executeWorkCommand(overlapping, { type: 'lock_clip', clipId: 'middle' });
    const voiced = executeWorkCommand(before, trim('one', 0, 160));
    expect(planVisualSyncToNarration(before, voiced)).toEqual({
      commands: [],
      extendedMainClipIds: [],
      shrunkMainClipIds: [],
      blockedByLockedClipIds: ['middle'],
    });
  });

  it('无法同时保留两处叠化且避免三段重叠时明确报错', () => {
    const before = {
      ...overlapping,
      tracks: [
        track('picture', 'main', opening, shot('middle', 60), shot('ending', 80)),
        track('voice', 'voice', primaryVoice),
      ],
    };
    const voiced = executeWorkCommand(before, trim('one', 0, 160));
    expect(() => planVisualSyncToNarration(before, voiced)).toThrow(
      /无法保留转场重叠 middle-ending/,
    );
  });

  it('依次扩展多幕到各自最晚句尾，整张修改卡只需撤销一次', () => {
    const before = work(
      track('main', 'main', opening, middle, shot('ending', 240)),
      track('voice', 'voice', primaryVoice, clip('two', 120), clip('three', 240)),
      track('alt-voice', 'voice', clip('alt', 0)),
    );
    const audioEdits = [
      move('three', 'voice', 330),
      trim('three', 330, 480),
      move('two', 'voice', 170),
      trim('two', 170, 310),
      trim('one', 0, 145),
      trim('alt', 0, 150),
    ];
    const voiced = executeCommands(before, audioEdits);
    const plan = planVisualSyncToNarration(before, voiced);
    const combined = [...audioEdits, ...plan.commands];
    const card = createModificationCard(before, 'sync', {
      summary: '批量配音及画面对齐',
      commands: combined,
      tunableParams: [],
      stagingScenePaths: [],
    });
    const history = new WorkHistoryEngine(before).acceptCard(card);

    expect(plan.extendedMainClipIds).toEqual(['opening', 'middle', 'ending']);
    expect(history.baseWork).toStrictEqual(executeCommands(before, combined));
    expect(visualRanges(history.baseWork)).toEqual({
      opening: [0, 150],
      middle: [170, 310],
      ending: [330, 480],
    });
    expect(history.undoStack).toHaveLength(1);
    expect(history.undo().baseWork).toStrictEqual(before);
    expect(history.undo().redo().baseWork).toStrictEqual(history.baseWork);
  });

  it.each([80, 100])('主画本就低于最小时长下限且旁白结束于 %i 时无需修改画面', (endTick) => {
    const voiced = executeWorkCommand(initial, trim('one', 0, endTick));
    expect(planVisualSyncToNarration(initial, voiced, ['one'])).toEqual({
      commands: [],
      extendedMainClipIds: [],
      shrunkMainClipIds: [],
      blockedByLockedClipIds: [],
    });
  });

  it('识别整句后移，显式筛选时只让选中的旁白拉长画面', () => {
    const before = work(
      track('picture', 'main', opening, middle, ending),
      track('voice', 'voice', primaryVoice, clip('three', 260)),
    );
    const voiced = executeWorkCommand(
      executeWorkCommand(before, move('one', 'voice', 50)),
      trim('three', 260, 480),
    );
    const plan = planVisualSyncToNarration(before, voiced, ['one']);
    expect(plan.extendedMainClipIds).toEqual(['opening']);
    expect(visualRanges(executeCommands(voiced, plan.commands))).toEqual({
      opening: [0, 150],
      middle: [170, 270],
      ending: [310, 410],
    });
    expect(planVisualSyncToNarration(before, voiced, []).commands).toEqual([]);
  });

  it.each([
    { nextStartTick: 100, expectedOwner: 'second' },
    { nextStartTick: 130, expectedOwner: 'first' },
  ])(
    '跨幕旁白在切点 $nextStartTick 时只归属 $expectedOwner',
    ({ nextStartTick, expectedOwner }) => {
      const before = work(
        track('main', 'main', shot('first', 0), shot('second', nextStartTick)),
        track('voice', 'voice', clip('boundary', 50)),
      );
      const voiced = executeWorkCommand(before, trim('boundary', 50, 270));
      const plan = planVisualSyncToNarration(before, voiced);
      expect(plan.extendedMainClipIds).toEqual([expectedOwner]);
      expect(visualRanges(executeCommands(voiced, plan.commands))[expectedOwner]?.[1]).toBe(270);
    },
  );

  it('没有原归属的尾部旁白不会拉长无关主画', () => {
    const before = work(track('main', 'main', opening), track('voice', 'voice', clip('tail', 100)));
    const voiced = executeWorkCommand(before, trim('tail', 100, 300));
    expect(planVisualSyncToNarration(before, voiced).commands).toEqual([]);
  });

  it.each(['opening', 'middle'])('定稿镜头 %s 会拦下整批命令', (clipId) => {
    const locked = executeWorkCommand(initial, { type: 'lock_clip', clipId });
    const voiced = executeWorkCommand(locked, trim('one', 0, 160));
    expect(planVisualSyncToNarration(locked, voiced)).toEqual({
      commands: [],
      extendedMainClipIds: [],
      shrunkMainClipIds: [],
      blockedByLockedClipIds: [clipId],
    });
  });

  it('跨轨挂靠的定稿元素会拦下镜头移动', () => {
    const annotation = {
      ...shot('annotation', 80, 520),
      effects: [
        {
          id: 'effect',
          kind: 'cursor' as const,
          smoothing: 0.5,
          showClicks: true,
          range: { startTick: 0, endTick: 60 },
          anchor: { targetClipId: 'middle', cueId: 'cue', offsetTicks: 0 },
        },
      ],
      locks: { locked: false, elementIds: ['effect'] },
    };
    const before = work(...initial.tracks, track('overlay', 'overlay', annotation));
    const voiced = executeWorkCommand(before, trim('one', 0, 160));
    expect(planVisualSyncToNarration(before, voiced)).toEqual({
      commands: [],
      extendedMainClipIds: [],
      shrunkMainClipIds: [],
      blockedByLockedClipIds: ['annotation'],
    });
  });

  it('从挂靠时间归属和顺延主画，继承的位移不重复发命令', () => {
    const follower = {
      ...ending,
      range: { startTick: 0, endTick: 100 },
      anchor: { targetClipId: 'middle', cueId: 'cue', offsetTicks: 140 },
    };
    const voice = {
      ...clip('anchored-voice', 400),
      anchor: { targetClipId: 'word-clock', cueId: 'cue', offsetTicks: 0 },
    };
    const before = work(
      track('picture', 'main', follower, middle, opening),
      track('voice', 'voice', voice),
      track('cues', 'cue', shot('word-clock', 0)),
    );
    const voiced = executeWorkCommand(before, trim('anchored-voice', 0, 160));
    const plan = planVisualSyncToNarration(before, voiced);
    expect(plan.commands).toEqual([move('middle', 'picture', 180), trim('opening', 0, 160)]);
    expect(visualRanges(executeCommands(voiced, plan.commands))).toEqual({
      opening: [0, 160],
      middle: [180, 280],
      ending: [320, 420],
    });
  });
});

describe('旁白变短时的主画同步收缩与安全边界', () => {
  const sec = (seconds: number) => Math.round(seconds * TICKS_PER_SECOND);
  const voice = (id: string, startTick: number, endTick: number) => ({
    ...clip(id, startTick),
    activeTakeId: 'take-1',
    range: { startTick, endTick },
    takes: [
      {
        id: 'take-1',
        label: '占位',
        payload: {
          kind: 'narration' as const,
          text: '测试台词',
          words: [
            {
              id: `${id}-word`,
              text: '测试台词',
              startTick: 0,
              endTick: Math.max(1, endTick - startTick),
            },
          ],
        },
      },
    ],
  });

  function applyVoiceRipple(
    doc: WorkDocument,
    durations: readonly (readonly [string, number])[],
  ): { voiced: WorkDocument; audioEdits: ProposedCommand[] } {
    let draft = doc;
    const audioEdits: ProposedCommand[] = [];
    for (const [clipId, newDuration] of durations) {
      const range = resolveTimeline(draft).clips.find((item) => item.clipId === clipId)?.range;
      if (!range) throw new Error(`缺少旁白 ${clipId}`);
      const plan = planNarrationRetime(draft, clipId, newDuration, 'ripple');
      expect(plan.blockedByLockedClipIds).toEqual([]);
      const trimCmd = trim(clipId, range.startTick, range.startTick + newDuration);
      const step: ProposedCommand[] =
        newDuration < range.endTick - range.startTick
          ? [trimCmd, ...plan.commands.map((cmd) => ProposedCommandSchema.parse(cmd))]
          : [...plan.commands.map((cmd) => ProposedCommandSchema.parse(cmd)), trimCmd];
      for (const cmd of step) {
        draft = executeWorkCommand(draft, cmd, { source: 'agent' });
        audioEdits.push(cmd);
      }
    }
    return { voiced: draft, audioEdits };
  }

  function allRanges(doc: WorkDocument) {
    return Object.fromEntries(
      resolveTimeline(doc).clips.map(({ clipId, range }) => [
        clipId,
        [range.startTick, range.endTick],
      ]),
    );
  }

  it('占位 6s 旁白变短并带句尾气口时，主画同步收缩并前移，单卡可整体撤销', () => {
    const before = work(
      track(
        'main',
        'main',
        shot('s1', sec(0), sec(6)),
        shot('s2', sec(6), sec(12)),
        shot('s3', sec(12), sec(15)),
      ),
      track('voice', 'voice', voice('v1', sec(0), sec(5.5)), voice('v2', sec(6), sec(11.5))),
    );
    const { voiced, audioEdits } = applyVoiceRipple(before, [
      ['v1', sec(3.5)],
      ['v2', sec(4.5)],
    ]);
    // v1: [0, 3.5s], v2 保留 0.5s 气口前移至 [4s, 8.5s]
    expect(allRanges(voiced)).toMatchObject({
      v1: [sec(0), sec(3.5)],
      v2: [sec(4), sec(8.5)],
    });

    const plan = planVisualSyncToNarration(before, voiced, ['v1', 'v2']);
    expect(plan.blockedByLockedClipIds).toEqual([]);
    expect(plan.extendedMainClipIds).toEqual([]);
    expect(plan.shrunkMainClipIds).toEqual(['s1', 's2']);

    const card = createModificationCard(before, 'shrink-sync', {
      summary: '真实配音变短同步收拢声画',
      commands: [...audioEdits, ...plan.commands],
      tunableParams: [],
      stagingScenePaths: [],
    });
    const history = new WorkHistoryEngine(before).acceptCard(card);
    // s1 保留 0.5s 尾气口缩至 [0, 4s]，s2 缩至 [4s, 9s]，无旁白尾幕 s3 跟随前移至 [9s, 12s]
    expect(visualRanges(history.baseWork)).toEqual({
      s1: [sec(0), sec(4)],
      s2: [sec(4), sec(9)],
      s3: [sec(9), sec(12)],
    });
    expect(history.undo().baseWork).toStrictEqual(before);
  });

  it('allowShrink 为 false 或后段旁白未前移时，不收缩留黑场且不抢跑', () => {
    const before = work(
      track('main', 'main', shot('s1', sec(0), sec(6)), shot('s2', sec(6), sec(12))),
      track('voice', 'voice', voice('v1', sec(0), sec(6)), voice('v2', sec(6), sec(12))),
    );
    // 模拟 compress_gaps：v1 缩到 4s，v2 仍停留在 6s 并缩到 10s
    const voiced = executeCommands(before, [
      trim('v1', sec(0), sec(4)),
      trim('v2', sec(6), sec(10)),
    ]);
    expect(planVisualSyncToNarration(before, voiced, ['v1', 'v2'], { allowShrink: false })).toEqual(
      {
        commands: [],
        extendedMainClipIds: [],
        shrunkMainClipIds: [],
        blockedByLockedClipIds: [],
      },
    );
    // 即使默认 allowShrink=true，由于 v2 未前移，s1 不得缩出黑场，仅尾幕 s2 可收缩
    const partial = planVisualSyncToNarration(before, voiced, ['v1', 'v2']);
    const after = executeCommands(voiced, partial.commands);
    expect(visualRanges(after)).toEqual({
      s1: [sec(0), sec(6)],
      s2: [sec(6), sec(10)],
    });
  });

  it('带叠化转场时主画同步收缩并前移，精确保留原转场重叠量', () => {
    const dissolve = (fromClipId: string, toClipId: string): TransitionSpec => ({
      id: `${fromClipId}-${toClipId}`,
      fromClipId,
      toClipId,
      kind: 'fade',
      durationTicks: sec(0.4),
    });
    const before: WorkDocument = {
      ...work(
        track(
          'main',
          'main',
          shot('s1', sec(0), sec(6)),
          shot('s2', sec(5.6), sec(11.6)),
          shot('s3', sec(11.2), sec(17.2)),
        ),
        track(
          'voice',
          'voice',
          voice('v1', sec(0), sec(5.6)),
          voice('v2', sec(5.6), sec(11.2)),
          voice('v3', sec(11.2), sec(17.2)),
        ),
      ),
      transitions: [dissolve('s1', 's2'), dissolve('s2', 's3')],
    };
    const { voiced } = applyVoiceRipple(before, [
      ['v1', sec(3.6)],
      ['v2', sec(4.6)],
      ['v3', sec(3)],
    ]);
    const plan = planVisualSyncToNarration(before, voiced, ['v1', 'v2', 'v3']);
    expect(plan.shrunkMainClipIds).toEqual(['s1', 's2', 's3']);
    const after = plan.commands.reduce(
      (draft, command) => executeWorkCommand(draft, command, { source: 'agent' }),
      voiced,
    );
    const main = resolveTimeline(after)
      .clips.filter(({ trackId }) => trackId === 'main')
      .map(({ clipId, range }) => [clipId, range.startTick, range.endTick]);
    expect(main).toEqual([
      ['s1', sec(0), sec(4)],
      ['s2', sec(3.6), sec(8.6)],
      ['s3', sec(8.2), sec(11.2)],
    ]);
    expect(after.transitions).toEqual(before.transitions);
  });

  it('词锚、主画挂靠、所属未挂靠叠加轨跟随前移，跨幕水印与底乐轨不动', () => {
    const wordAnchored = {
      ...shot('word-badge', 0, sec(1)),
      anchor: { targetClipId: 'v2', cueId: 'v2-word', offsetTicks: sec(0.5) },
    };
    const mainAnchored = {
      ...shot('cue-badge', 0, sec(1)),
      anchor: { targetClipId: 's2', cueId: 'cue', offsetTicks: sec(1) },
    };
    const containedOverlay = shot('shot2-callout', sec(6.5), sec(8.5));
    const watermark = shot('watermark', sec(0), sec(12));
    const bgm = {
      ...clip('bgm', sec(0)),
      range: { startTick: sec(0), endTick: sec(12) },
    };
    const before = work(
      track('main', 'main', shot('s1', sec(0), sec(6)), shot('s2', sec(6), sec(12))),
      track('voice', 'voice', voice('v1', sec(0), sec(6)), voice('v2', sec(6), sec(12))),
      track('overlay', 'overlay', wordAnchored, mainAnchored, containedOverlay, watermark),
      track('audio', 'audio', bgm),
    );
    const { voiced } = applyVoiceRipple(before, [
      ['v1', sec(4)],
      ['v2', sec(5)],
    ]);
    const plan = planVisualSyncToNarration(before, voiced, ['v1', 'v2']);
    const after = executeCommands(voiced, plan.commands);
    expect(allRanges(after)).toEqual({
      s1: [sec(0), sec(4)],
      s2: [sec(4), sec(9)],
      v1: [sec(0), sec(4)],
      v2: [sec(4), sec(9)],
      'word-badge': [sec(4.5), sec(5.5)],
      'cue-badge': [sec(5), sec(6)],
      'shot2-callout': [sec(4.5), sec(6.5)],
      watermark: [sec(0), sec(12)],
      bgm: [sec(0), sec(12)],
    });
  });

  it('收缩时遇到定稿主画、定稿叠加轨或跨轨定稿元素均整组拦截并列出阻挡片段', () => {
    const containedOverlay = shot('shot2-callout', sec(6.5), sec(8.5));
    const before = work(
      track('main', 'main', shot('s1', sec(0), sec(6)), shot('s2', sec(6), sec(12))),
      track('voice', 'voice', voice('v1', sec(0), sec(6)), voice('v2', sec(6), sec(12))),
      track('overlay', 'overlay', containedOverlay),
    );
    const { voiced } = applyVoiceRipple(before, [
      ['v1', sec(4)],
      ['v2', sec(5)],
    ]);
    for (const lockedId of ['s1', 's2', 'shot2-callout'] as const) {
      const lockedBefore = executeWorkCommand(before, { type: 'lock_clip', clipId: lockedId });
      const lockedVoiced = executeWorkCommand(voiced, { type: 'lock_clip', clipId: lockedId });
      expect(planVisualSyncToNarration(lockedBefore, lockedVoiced, ['v1', 'v2'])).toEqual({
        commands: [],
        extendedMainClipIds: [],
        shrunkMainClipIds: [],
        blockedByLockedClipIds: [lockedId],
      });
    }
  });

  it('遵守 0.5 秒、原语动作、原理模板 beats/stages 与挂靠 cue 的最短安全时长，不删片段', () => {
    const tinyTarget = shot('tiny', sec(0), sec(6));
    const animatedPrimitive = {
      ...shot('prim-anim', sec(6), sec(12)),
      activeTakeId: 'take-1',
      takes: [
        {
          id: 'take-1',
          label: '带动作原语',
          payload: {
            kind: 'primitive_scene' as const,
            objects: [{ id: 'box', kind: 'callout_card' as const, title: '标题', body: '正文' }],
            actions: [
              {
                id: 'step-1',
                targetId: 'box',
                kind: 'highlight' as const,
                timing: { atTick: sec(3.5) },
                durationTicks: sec(0.5),
                params: {},
              },
            ],
          },
        },
      ],
    };
    const stagedTemplate = {
      ...shot('staged-tpl', sec(12), sec(18)),
      activeTakeId: 'take-1',
      takes: [
        {
          id: 'take-1',
          label: '多阶段原理模板',
          payload: {
            kind: 'custom_scene' as const,
            path: 'scenes/demo.ts',
            runtime: 'canvas2d' as const,
            props: {
              stages: [
                { at: 0, props: { title: '阶段一' } },
                { at: 3.0, props: { title: '阶段二', beats: [0, 0.8] } },
              ],
            },
          },
        },
      ],
    };
    const proportionalCustom = {
      ...shot('prop-custom', sec(18), sec(24)),
      activeTakeId: 'take-1',
      takes: [
        {
          id: 'take-1',
          label: '按比例自定义画面',
          payload: {
            kind: 'custom_scene' as const,
            path: 'scenes/ratio.ts',
            runtime: 'canvas2d' as const,
            props: { title: '按比例渲染' },
          },
        },
      ],
    };
    const cueHolder = {
      ...shot('cue-holder', sec(24), sec(30)),
      cues: [{ id: 'late-cue', label: '晚锚点', atTick: sec(4.2) }],
    };
    const cueFollower = {
      ...shot('cue-follower', 0, sec(1)),
      anchor: { targetClipId: 'cue-holder', cueId: 'late-cue', offsetTicks: 0 },
    };
    const before = work(
      track(
        'main',
        'main',
        tinyTarget,
        animatedPrimitive,
        stagedTemplate,
        proportionalCustom,
        cueHolder,
      ),
      track(
        'voice',
        'voice',
        voice('v1', sec(0), sec(6)),
        voice('v2', sec(6), sec(12)),
        voice('v3', sec(12), sec(18)),
        voice('v4', sec(18), sec(24)),
        voice('v5', sec(24), sec(30)),
      ),
      track('overlay', 'overlay', cueFollower),
    );
    const { voiced } = applyVoiceRipple(before, [
      ['v1', sec(0.2)],
      ['v2', sec(2)],
      ['v3', sec(2)],
      ['v4', sec(3)],
      ['v5', sec(2)],
    ]);
    const plan = planVisualSyncToNarration(before, voiced, ['v1', 'v2', 'v3', 'v4', 'v5']);
    const after = executeCommands(voiced, plan.commands);
    const ranges = visualRanges(after);
    // tiny 不短于 0.5s；prim-anim 不短于动作结束 4.0s；staged-tpl 不短于 3.0+0.8+0.5=4.3s；
    // prop-custom 无绝对时间锚点正常缩至 3.0s（但不得低于下段入点约束）；cue-holder 不短于 late-cue+1 tick
    expect((ranges.tiny?.[1] ?? 0) - (ranges.tiny?.[0] ?? 0)).toBe(MIN_MAIN_CLIP_DURATION_TICKS);
    expect((ranges['prim-anim']?.[1] ?? 0) - (ranges['prim-anim']?.[0] ?? 0)).toBe(sec(4));
    expect((ranges['staged-tpl']?.[1] ?? 0) - (ranges['staged-tpl']?.[0] ?? 0)).toBe(sec(4.3));
    expect((ranges['prop-custom']?.[1] ?? 0) - (ranges['prop-custom']?.[0] ?? 0)).toBe(
      MIN_MAIN_CLIP_DURATION_TICKS,
    );
    expect((ranges['cue-holder']?.[1] ?? 0) - (ranges['cue-holder']?.[0] ?? 0)).toBe(sec(4.2) + 1);
    expect(resolveTimeline(after).unresolved).toEqual([]);
    expect(after.tracks.find(({ id }) => id === 'main')?.clips).toHaveLength(5);

    // 单独验证无显式 beats/stages 的自定义画面按真实配音时长 6s -> 4s 正常收缩
    const soloBefore = work(
      track('main', 'main', {
        ...proportionalCustom,
        range: { startTick: sec(0), endTick: sec(6) },
      }),
      track('voice', 'voice', voice('solo-v', sec(0), sec(6))),
    );
    const { voiced: soloVoiced } = applyVoiceRipple(soloBefore, [['solo-v', sec(4)]]);
    const soloPlan = planVisualSyncToNarration(soloBefore, soloVoiced, ['solo-v']);
    expect(soloPlan.shrunkMainClipIds).toEqual(['prop-custom']);
    expect(visualRanges(executeCommands(soloVoiced, soloPlan.commands))).toEqual({
      'prop-custom': [sec(0), sec(4)],
    });
  });

  it('多句混合有长有短时同时处理延展、收缩与反向位移且每步无重叠', () => {
    const before = work(
      track(
        'main',
        'main',
        shot('s1', sec(0), sec(6)),
        shot('s2', sec(6), sec(12)),
        shot('s3', sec(12), sec(18)),
        shot('s4', sec(18), sec(24)),
      ),
      track(
        'voice',
        'voice',
        voice('v1', sec(0), sec(6)),
        voice('v2', sec(6), sec(12)),
        voice('v3', sec(12), sec(18)),
        voice('v4', sec(18), sec(24)),
      ),
    );
    // 第 1 句变长 6s->8s，第 2 句变短 6s->3s，第 3 句变长 6s->7s，第 4 句变短 6s->4s
    const { voiced } = applyVoiceRipple(before, [
      ['v1', sec(8)],
      ['v2', sec(3)],
      ['v3', sec(7)],
      ['v4', sec(4)],
    ]);
    const plan = planVisualSyncToNarration(before, voiced, ['v1', 'v2', 'v3', 'v4']);
    expect(plan.extendedMainClipIds).toEqual(['s1', 's3']);
    expect(plan.shrunkMainClipIds).toEqual(['s2', 's4']);
    const after = executeCommands(voiced, plan.commands);
    expect(visualRanges(after)).toEqual({
      s1: [sec(0), sec(8)],
      s2: [sec(8), sec(11)],
      s3: [sec(11), sec(18)],
      s4: [sec(18), sec(22)],
    });
  });
});
