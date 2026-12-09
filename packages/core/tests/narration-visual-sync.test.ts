import {
  ProposedCommandSchema,
  type ProposedCommand,
  type TransitionSpec,
  type WorkDocument,
} from '@linetest/contracts';
import { describe, expect, it } from 'vitest';
import {
  createModificationCard,
  executeWorkCommand,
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

  it.each([80, 100])('旁白结束于 %i 时无需修改画面', (endTick) => {
    const voiced = executeWorkCommand(initial, trim('one', 0, endTick));
    expect(planVisualSyncToNarration(initial, voiced, ['one'])).toEqual({
      commands: [],
      extendedMainClipIds: [],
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
