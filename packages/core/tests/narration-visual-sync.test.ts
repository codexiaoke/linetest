import {
  ProposedCommandSchema,
  TICKS_PER_SECOND,
  WorkDocumentSchema,
  type ProposedCommand,
  type Take,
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
      clampedMainClips: [],
      beatsNeedRealign: [],
      beatsNeedRealignDetails: [],
      occlusionRelaxedMainClipIds: [],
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
      clampedMainClips: [],
      beatsNeedRealign: [],
      beatsNeedRealignDetails: [],
      occlusionRelaxedMainClipIds: [],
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
      clampedMainClips: [],
      beatsNeedRealign: [],
      beatsNeedRealignDetails: [],
      occlusionRelaxedMainClipIds: [],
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
      clampedMainClips:
        endTick < 100
          ? [
              {
                clipId: 'opening',
                title: 'opening',
                requestedTicks: 100 - endTick,
                appliedTicks: 0,
                unappliedSeconds: expect.any(Number),
                reason: expect.stringContaining('0.5 秒'),
              },
            ]
          : [],
      beatsNeedRealign: [],
      beatsNeedRealignDetails: [],
      occlusionRelaxedMainClipIds: [],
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
      clampedMainClips: [],
      beatsNeedRealign: [],
      beatsNeedRealignDetails: [],
      occlusionRelaxedMainClipIds: [],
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
      clampedMainClips: [],
      beatsNeedRealign: [],
      beatsNeedRealignDetails: [],
      occlusionRelaxedMainClipIds: [],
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
        clampedMainClips: [],
        beatsNeedRealign: [],
        beatsNeedRealignDetails: [],
        occlusionRelaxedMainClipIds: [],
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

  it('词锚、主画挂靠、所属未挂靠叠加轨跟随前移，铺满全片水印与底乐裁至新片尾', () => {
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
      watermark: [sec(0), sec(9)],
      bgm: [sec(0), sec(9)],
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
        clampedMainClips: [],
        beatsNeedRealign: [],
        beatsNeedRealignDetails: [],
        occlusionRelaxedMainClipIds: [],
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
    // 因前序钳位已同步回退后续旁白，prop-custom 无绝对时间锚点得以正常缩至 3.0s；cue-holder 不短于 late-cue+1 tick
    expect((ranges.tiny?.[1] ?? 0) - (ranges.tiny?.[0] ?? 0)).toBe(MIN_MAIN_CLIP_DURATION_TICKS);
    expect((ranges['prim-anim']?.[1] ?? 0) - (ranges['prim-anim']?.[0] ?? 0)).toBe(sec(4));
    expect((ranges['staged-tpl']?.[1] ?? 0) - (ranges['staged-tpl']?.[0] ?? 0)).toBe(sec(4.3));
    expect((ranges['prop-custom']?.[1] ?? 0) - (ranges['prop-custom']?.[0] ?? 0)).toBe(sec(3));
    expect((ranges['cue-holder']?.[1] ?? 0) - (ranges['cue-holder']?.[0] ?? 0)).toBe(sec(4.2) + 1);
    const finalAll = allRanges(after);
    expect(finalAll.v1?.[0]).toBe(ranges.tiny?.[0]);
    expect(finalAll.v2?.[0]).toBe(ranges['prim-anim']?.[0]);
    expect(finalAll.v3?.[0]).toBe(ranges['staged-tpl']?.[0]);
    expect(finalAll.v4?.[0]).toBe(ranges['prop-custom']?.[0]);
    expect(finalAll.v5?.[0]).toBe(ranges['cue-holder']?.[0]);
    expect(plan.clampedMainClips.map((item) => item.clipId)).toEqual([
      'tiny',
      'prim-anim',
      'staged-tpl',
      'cue-holder',
    ]);
    expect(plan.beatsNeedRealign).toEqual(['staged-tpl']);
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

  describe('真实多幕作品修正：主画钳位防错位、整幕叠加与音效底乐跟随', () => {
    const primitiveWithAction = (
      id: string,
      startSec: number,
      endSec: number,
      actionEndSec: number,
    ) => ({
      ...shot(id, sec(startSec), sec(endSec)),
      activeTakeId: 'take-1',
      takes: [
        {
          id: 'take-1',
          label: '带动作原语',
          payload: {
            kind: 'primitive_scene' as const,
            objects: [{ id: `${id}-box`, kind: 'callout_card' as const, title: id, body: '内容' }],
            actions: [
              {
                id: `${id}-act`,
                targetId: `${id}-box`,
                kind: 'highlight' as const,
                timing: { atTick: sec(actionEndSec - 0.5) },
                durationTicks: sec(0.5),
                params: {},
              },
            ],
          },
        },
      ],
    });

    const overlayTemplate = (
      id: string,
      startSec: number,
      endSec: number,
      props: Extract<Take['payload'], { kind: 'custom_scene' }>['props'],
    ) => ({
      ...shot(id, sec(startSec), sec(endSec)),
      activeTakeId: 'take-1',
      takes: [
        {
          id: 'take-1',
          label: '整幕原理模板',
          payload: {
            kind: 'custom_scene' as const,
            path: `scenes/${id}.ts`,
            runtime: 'canvas2d' as const,
            props,
          },
        },
      ],
    });

    const audioMediaClip = (
      id: string,
      startSec: number,
      endSec: number,
      options?: {
        loop?: boolean;
        loopOffsetTicks?: number;
        effects?: WorkDocument['tracks'][number]['clips'][number]['effects'];
      },
    ) => ({
      ...clip(id, sec(startSec)),
      activeTakeId: 'take-1',
      range: { startTick: sec(startSec), endTick: sec(endSec) },
      effects: options?.effects ?? [],
      takes: [
        {
          id: 'take-1',
          label: id,
          payload: {
            kind: 'media' as const,
            assetId: `${id}-asset`,
            stream: 'audio' as const,
            ...(options?.loop
              ? {
                  playback: { mode: 'play' as const, speed: 1, reverse: false, loop: true },
                  ...(options.loopOffsetTicks !== undefined
                    ? { loopOffsetTicks: options.loopOffsetTicks }
                    : {}),
                }
              : {}),
          },
        },
      ],
    });

    function buildMultiActWork(): WorkDocument {
      const assets = [
        'bgm-full',
        'sfx-act1-tail',
        'sfx-act2',
        'sfx-chime',
        'audio-partial-bed',
      ].map((id, index) => ({
        id: `${id}-asset`,
        kind: 'audio' as const,
        sha256: String(index + 1).repeat(64),
        durationTicks: sec(16),
        licenseStatus: 'owned' as const,
        location: { kind: 'archived' as const, path: `assets/${id}.wav` },
      }));
      return WorkDocumentSchema.parse({
        ...work(),
        assets,
        tracks: [
          track(
            'main',
            'main',
            // 第一幕（3 镜头，均含原语动作，最晚分别到 3.50s / 6.69s / 7.26s）
            primitiveWithAction('s1-1-v', 0, 6.81, 3.5),
            primitiveWithAction('s1-2-v', 6.81, 15.24, 6.69),
            primitiveWithAction('s1-3-v', 15.24, 23.88, 7.26),
            // 第二幕（2 镜头）
            primitiveWithAction('s2-1-v', 23.88, 30.91, 4.0),
            primitiveWithAction('s2-2-v', 30.91, 40.69, 5.0),
            // 第三幕（3 镜头）
            primitiveWithAction('s3-1-v', 40.69, 48.72, 4.0),
            primitiveWithAction('s3-2-v', 48.72, 54.49, 3.0),
            primitiveWithAction('s3-3-v', 54.49, 63.67, 4.0),
          ),
          track(
            'voice',
            'voice',
            voice('s1-1-n', sec(0), sec(6.46)),
            voice('s1-2-n', sec(6.81), sec(14.89)),
            voice('s1-3-n', sec(15.24), sec(23.28)),
            voice('s2-1-n', sec(23.88), sec(30.56)),
            voice('s2-2-n', sec(30.91), sec(40.09)),
            voice('s3-1-n', sec(40.69), sec(48.37)),
            voice('s3-2-n', sec(48.72), sec(54.14)),
            voice('s3-3-n', sec(54.49), sec(63.07)),
          ),
          track(
            'overlay',
            'overlay',
            overlayTemplate('ov-act1', 0, 23.88, {
              stages: [
                { at: 0, props: { title: '第一幕阶段一' } },
                { at: 8, props: { title: '第一幕阶段二', beats: [0.5, 2.5] } },
              ],
            }),
            overlayTemplate('ov-act2', 23.88, 40.69, {
              title: '第二幕',
              beats: [0.6, 3.2, 7.0],
            }),
            overlayTemplate('ov-act3', 40.69, 63.67, {
              title: '第三幕',
              beats: [0.8, 4.0],
            }),
            shot('ov-watermark', sec(0), sec(63.67)),
          ),
          track(
            'bgm',
            'audio',
            audioMediaClip('bgm-full', 0, 63.67, {
              loop: true,
              loopOffsetTicks: 12_000,
              effects: [
                {
                  id: 'bgm-gain',
                  kind: 'gain',
                  range: { startTick: 0, endTick: sec(63.67) },
                  gainDb: -18,
                  fadeInTicks: sec(0.5),
                  fadeOutTicks: sec(1.2),
                },
              ],
            }),
          ),
          track(
            'sfx',
            'audio',
            // 第一幕末尾点状音效（s1-3-v 缩短后会超出尾点，需夹回尾点前）
            audioMediaClip('sfx-act1-tail', 23.45, 23.57),
            // 第二幕点状音效（跟随前移 6.43s）
            audioMediaClip('sfx-act2', 40.26, 40.56),
            // 跨第二/三幕切点的 0.8s 短音效（入点在 s2-2-v 内，整体前移 6.43s）
            audioMediaClip('sfx-chime', 40.5, 41.3),
            // 覆盖第 2-3 幕部分区间的长音乐（非全片、非点状音效，应保持不动）
            audioMediaClip('audio-partial-bed', 23.88, 54.49),
          ),
        ],
      });
    }

    it('B-1 真实多幕结构：主画钳位不引发整片漂移，整幕叠加/水印/底乐/点状音效精准跟随并上报告警', () => {
      const before = buildMultiActWork();
      // 第一幕 3 句旁白分别缩至 3.08s / 3.60s / 3.02s（共缩 12.88s）
      const { voiced, audioEdits } = applyVoiceRipple(before, [
        ['s1-1-n', sec(3.08)],
        ['s1-2-n', sec(3.6)],
        ['s1-3-n', sec(3.02)],
      ]);
      const plan = planVisualSyncToNarration(before, voiced, ['s1-1-n', 's1-2-n', 's1-3-n']);

      expect(plan.blockedByLockedClipIds).toEqual([]);
      expect(plan.shrunkMainClipIds).toEqual(['s1-1-v', 's1-2-v', 's1-3-v']);
      expect(plan.clampedMainClips).toEqual([
        {
          clipId: 's1-1-v',
          title: 's1-1-v',
          requestedTicks: sec(3.38),
          appliedTicks: sec(3.31),
          unappliedSeconds: 0.07,
          reason: expect.stringContaining('原语动画'),
        },
        {
          clipId: 's1-2-v',
          title: 's1-2-v',
          requestedTicks: sec(4.48),
          appliedTicks: sec(1.74),
          unappliedSeconds: 2.74,
          reason: expect.stringContaining('原语动画'),
        },
        {
          clipId: 's1-3-v',
          title: 's1-3-v',
          requestedTicks: sec(5.02),
          appliedTicks: sec(1.38),
          unappliedSeconds: 3.64,
          reason: expect.stringContaining('原语动画'),
        },
      ]);
      // 仅第一幕整幕叠加缩短，应进入 beatsNeedRealign；第二、三幕仅平移不变时长，不应误报
      expect(plan.beatsNeedRealign).toEqual(['ov-act1']);

      const card = createModificationCard(before, 'r3-b1-sync', {
        summary: '第一幕变短全轨声画同步',
        commands: [...audioEdits, ...plan.commands],
        tunableParams: [],
        stagingScenePaths: [],
      });
      const history = new WorkHistoryEngine(before).acceptCard(card);
      const after = history.baseWork;
      const ranges = allRanges(after);

      // 1. 钳位不漂移：每幕每个主画起点 === 其首条旁白起点（零错位！）
      const pairs = [
        ['s1-1-v', 's1-1-n'],
        ['s1-2-v', 's1-2-n'],
        ['s1-3-v', 's1-3-n'],
        ['s2-1-v', 's2-1-n'],
        ['s2-2-v', 's2-2-n'],
        ['s3-1-v', 's3-1-n'],
        ['s3-2-v', 's3-2-n'],
        ['s3-3-v', 's3-3-n'],
      ] as const;
      for (const [mainId, voiceId] of pairs) {
        expect(ranges[mainId]?.[0]).toBe(ranges[voiceId]?.[0]);
        expect(ranges[voiceId]?.[1]).toBeLessThanOrEqual(ranges[mainId]?.[1] ?? 0);
      }

      // 第一幕主画共缩 6.43s（23.88 -> 17.45），第 2/3 幕整体前移 6.43s，新片尾 57.24s
      expect(ranges['s1-1-v']).toEqual([sec(0), sec(3.5)]);
      expect(ranges['s1-2-v']).toEqual([sec(3.5), sec(10.19)]);
      expect(ranges['s1-3-v']).toEqual([sec(10.19), sec(17.45)]);
      expect(ranges['s2-1-v']).toEqual([sec(17.45), sec(24.48)]);
      expect(ranges['s2-2-v']).toEqual([sec(24.48), sec(34.26)]);
      expect(ranges['s3-3-v']).toEqual([sec(48.06), sec(57.24)]);

      // 旁白回退后，第 1 幕 3 句各自末尾保留镜内停顿，第 2 幕起精准对齐主画
      expect(ranges['s1-1-n']).toEqual([sec(0), sec(3.08)]);
      expect(ranges['s1-2-n']).toEqual([sec(3.5), sec(7.1)]);
      expect(ranges['s1-3-n']).toEqual([sec(10.19), sec(13.21)]);
      expect(ranges['s2-1-n']).toEqual([sec(17.45), sec(24.13)]);
      expect(ranges['s3-3-n']).toEqual([sec(48.06), sec(56.64)]);

      // 2. 整幕叠加前移并缩短，不改 props；水印裁到新片尾 57.24s
      expect(ranges['ov-act1']).toEqual([sec(0), sec(17.45)]);
      expect(ranges['ov-act2']).toEqual([sec(17.45), sec(34.26)]);
      expect(ranges['ov-act3']).toEqual([sec(34.26), sec(57.24)]);
      expect(ranges['ov-watermark']).toEqual([sec(0), sec(57.24)]);
      const ovAct1After = after.tracks
        .find(({ id }) => id === 'overlay')
        ?.clips.find(({ id }) => id === 'ov-act1');
      expect(ovAct1After?.takes[0]?.payload).toEqual(
        before.tracks.find(({ id }) => id === 'overlay')?.clips[0]?.takes[0]?.payload,
      );

      // 3. 铺满全片底乐裁到新片尾 57.24s，保留淡入/淡出时长与循环相位
      expect(ranges['bgm-full']).toEqual([sec(0), sec(57.24)]);
      const bgmAfter = after.tracks
        .find(({ id }) => id === 'bgm')
        ?.clips.find(({ id }) => id === 'bgm-full');
      expect(bgmAfter?.effects[0]).toMatchObject({
        kind: 'gain',
        range: { startTick: 0, endTick: sec(57.24) },
        gainDb: -18,
        fadeInTicks: sec(0.5),
        fadeOutTicks: sec(1.2),
      });
      expect(bgmAfter?.takes[0]?.payload).toMatchObject({
        kind: 'media',
        playback: { mode: 'play', loop: true },
        loopOffsetTicks: 12_000,
      });

      // 4. 点状音效跟随主画（超尾夹回），跨切点短音效跟随，局部长音频不动
      expect(ranges['sfx-act1-tail']).toEqual([sec(17.33), sec(17.45)]);
      expect(ranges['sfx-act2']).toEqual([sec(33.83), sec(34.13)]);
      expect(ranges['sfx-chime']).toEqual([sec(34.07), sec(34.87)]);
      expect(ranges['audio-partial-bed']).toEqual([sec(23.88), sec(54.49)]);

      // 5. 整张卡单次撤销完全恢复原状
      expect(history.undo().baseWork).toStrictEqual(before);
    });

    it('铺满全片底乐含独立尾部淡出特效时，裁尾同时左移淡出窗并保持淡出时长', () => {
      const before = buildMultiActWork();
      const bgmClip = before.tracks.find(({ id }) => id === 'bgm')?.clips[0];
      if (!bgmClip) throw new Error('缺少底乐片段');
      bgmClip.effects = [
        {
          id: 'tail-fade',
          kind: 'gain',
          range: { startTick: sec(61.67), endTick: sec(63.67) },
          gainDb: -18,
          fadeOutTicks: sec(2),
        },
      ];
      const { voiced } = applyVoiceRipple(before, [
        ['s1-1-n', sec(3.08)],
        ['s1-2-n', sec(3.6)],
        ['s1-3-n', sec(3.02)],
      ]);
      const plan = planVisualSyncToNarration(before, voiced, ['s1-1-n', 's1-2-n', 's1-3-n']);
      const after = executeCommands(voiced, plan.commands);
      const afterBgm = after.tracks.find(({ id }) => id === 'bgm')?.clips[0];
      expect(afterBgm?.range).toEqual({ startTick: 0, endTick: sec(57.24) });
      expect(afterBgm?.effects).toEqual([
        {
          id: 'tail-fade',
          kind: 'gain',
          range: { startTick: sec(55.24), endTick: sec(57.24) },
          gainDb: -18,
          fadeOutTicks: sec(2),
        },
      ]);
    });

    it('叠加片段起止点落在主画间隙时按左侧主画位移映射', () => {
      const before = work(
        track('main', 'main', shot('s1', sec(0), sec(6)), shot('s2', sec(7), sec(13))),
        track('voice', 'voice', voice('v1', sec(0), sec(6)), voice('v2', sec(7), sec(13))),
        track('overlay', 'overlay', shot('gap-span', sec(6.3), sec(13))),
      );
      const { voiced } = applyVoiceRipple(before, [['v1', sec(4)]]);
      const plan = planVisualSyncToNarration(before, voiced, ['v1']);
      const after = executeCommands(voiced, plan.commands);
      // s1: [0, 4s], gap 1s, s2: [5s, 11s]; gap-span 起点距 s1 尾 +0.3s -> 4.3s，终点贴 s2 尾 -> 11s
      expect(allRanges(after)['gap-span']).toEqual([sec(4.3), sec(11)]);
    });

    it('整幕叠加、水印、底乐或点状音效任一定稿锁均整组拦截', () => {
      const before = buildMultiActWork();
      const { voiced } = applyVoiceRipple(before, [
        ['s1-1-n', sec(3.08)],
        ['s1-2-n', sec(3.6)],
        ['s1-3-n', sec(3.02)],
      ]);
      for (const lockedId of ['ov-act1', 'ov-watermark', 'bgm-full', 'sfx-act2'] as const) {
        const lockedBefore = executeWorkCommand(before, { type: 'lock_clip', clipId: lockedId });
        const lockedVoiced = executeWorkCommand(voiced, { type: 'lock_clip', clipId: lockedId });
        const plan = planVisualSyncToNarration(lockedBefore, lockedVoiced, [
          's1-1-n',
          's1-2-n',
          's1-3-n',
        ]);
        expect(plan.commands).toEqual([]);
        expect(plan.blockedByLockedClipIds).toEqual([lockedId]);
      }
    });

    it('变长行为与 compress_gaps 均不回归', () => {
      const before = buildMultiActWork();
      // 1. 变长：s1-1-n 从 6.46s 延长到 8.46s（超出 s1-1-v 原尾 6.81s 共 1.65s，主画与整幕叠加顺延 +1.65s）
      const { voiced: extended } = applyVoiceRipple(before, [['s1-1-n', sec(8.46)]]);
      const extPlan = planVisualSyncToNarration(before, extended, ['s1-1-n']);
      expect(extPlan.clampedMainClips).toEqual([]);
      expect(extPlan.beatsNeedRealign).toEqual(['ov-act1']);
      const afterExt = executeCommands(extended, extPlan.commands);
      const extRanges = allRanges(afterExt);
      expect(extRanges['s1-1-v']).toEqual([sec(0), sec(8.46)]);
      expect(extRanges['ov-act1']).toEqual([sec(0), sec(25.53)]);
      expect(extRanges['ov-act2']).toEqual([sec(25.53), sec(42.34)]);
      expect(extRanges['sfx-act2']).toEqual([sec(41.91), sec(42.21)]);
      // 变长时不截断全片水印/底乐
      expect(extRanges['ov-watermark']).toEqual([sec(0), sec(63.67)]);
      expect(extRanges['bgm-full']).toEqual([sec(0), sec(63.67)]);

      // 2. compress_gaps（allowShrink: false）：变短时不收缩任何主画/叠加/底乐
      const { voiced: shrunk } = applyVoiceRipple(before, [['s1-1-n', sec(3.08)]]);
      const keepPlan = planVisualSyncToNarration(before, shrunk, ['s1-1-n'], {
        allowShrink: false,
      });
      expect(keepPlan).toEqual({
        commands: [],
        blockedByLockedClipIds: [],
        extendedMainClipIds: [],
        shrunkMainClipIds: [],
        clampedMainClips: [],
        beatsNeedRealign: [],
        beatsNeedRealignDetails: [],
        occlusionRelaxedMainClipIds: [],
      });
    });

    describe('被不透明原理模板完全遮挡的主画放开动画钳位与点名明细', () => {
      const titledPrimitiveWithAction = (
        id: string,
        title: string,
        startSec: number,
        endSec: number,
        actionEndSec: number,
      ) => ({
        ...primitiveWithAction(id, startSec, endSec, actionEndSec),
        title,
      });

      const principleOverlay = (
        id: string,
        title: string,
        startSec: number,
        endSec: number,
        options?: {
          templateId?: Extract<Take['payload'], { kind: 'custom_scene' }>['templateId'];
          transform?: WorkDocument['tracks'][number]['clips'][number]['transform'];
          aspectOverrides?: WorkDocument['tracks'][number]['clips'][number]['aspectOverrides'];
          props?: Extract<Take['payload'], { kind: 'custom_scene' }>['props'];
        },
      ) => ({
        ...shot(id, sec(startSec), sec(endSec)),
        title,
        ...(options?.transform ? { transform: options.transform } : {}),
        aspectOverrides: options?.aspectOverrides ?? {},
        activeTakeId: 'take-1',
        takes: [
          {
            id: 'take-1',
            label: title,
            payload: {
              kind: 'custom_scene' as const,
              path: `scenes/${id}.ts`,
              runtime: 'canvas2d' as const,
              ...(options?.templateId !== undefined ? { templateId: options.templateId } : {}),
              props: options?.props ?? {
                stages: [
                  { at: 0, props: { title: '阶段一' } },
                  { at: 8, props: { title: '阶段二', beats: [0.5, 2.5] } },
                ],
              },
            },
          },
        ],
      });

      function buildRealActStructureWork(
        overlayClips: WorkDocument['tracks'][number]['clips'],
      ): WorkDocument {
        return WorkDocumentSchema.parse({
          ...work(),
          tracks: [
            track(
              'main',
              'main',
              // 第一幕（3 镜头，结构与真机第 1 幕一致：动作最晚分别到 3.50s / 6.69s / 7.26s）
              titledPrimitiveWithAction('s1-1-v', '第一幕 · 镜1 逐词生成', 0, 6.81, 3.5),
              titledPrimitiveWithAction('s1-2-v', '第一幕 · 镜2 显存带宽', 6.81, 15.24, 6.69),
              titledPrimitiveWithAction('s1-3-v', '第一幕 · 镜3 瓶颈根因', 15.24, 23.88, 7.26),
              // 第二幕（2 镜头，不带叠加，动作最晚到 5.00s）
              titledPrimitiveWithAction('s2-1-v', '第二幕 · 镜1 草稿模型', 23.88, 30.91, 5.0),
              titledPrimitiveWithAction('s2-2-v', '第二幕 · 镜2 并行验证', 30.91, 40.69, 5.0),
            ),
            track(
              'voice',
              'voice',
              voice('s1-1-n', sec(0), sec(6.46)),
              voice('s1-2-n', sec(6.81), sec(14.89)),
              voice('s1-3-n', sec(15.24), sec(23.28)),
              voice('s2-1-n', sec(23.88), sec(30.56)),
              voice('s2-2-n', sec(30.91), sec(40.09)),
            ),
            track('overlay', 'overlay', ...overlayClips),
          ],
        });
      }

      it('真机第 1 幕结构：被不透明原理模板完全遮挡的主画放开动画钳位，第 2 幕无遮挡主画仍钳位并带标题', () => {
        const before = buildRealActStructureWork([
          principleOverlay('ov-act1', '第一幕 · 逐词解码与显存带宽', 0, 23.88, {
            templateId: 'principle_timeline_bars',
          }),
        ]);
        // 第 1 幕 3 条旁白缩至真机时长 2.96s / 3.84s / 3.42s；第 2 幕第 1 句缩至 3.20s（期望 3.55s < 动作 5.00s）
        const { voiced, audioEdits } = applyVoiceRipple(before, [
          ['s1-1-n', sec(2.96)],
          ['s1-2-n', sec(3.84)],
          ['s1-3-n', sec(3.42)],
          ['s2-1-n', sec(3.2)],
        ]);
        const plan = planVisualSyncToNarration(before, voiced, [
          's1-1-n',
          's1-2-n',
          's1-3-n',
          's2-1-n',
        ]);

        // 1. 第 1 幕 3 个主画被原理模板完全遮挡：全部放开原语动画下限，不再进入 clampedMainClips
        expect(plan.occlusionRelaxedMainClipIds).toEqual(['s1-1-v', 's1-2-v', 's1-3-v']);
        // 2. 第 2 幕无遮挡主画仍按原语动作时刻（5.00s）钳位，且 clampedMainClips 含其 title
        expect(plan.clampedMainClips).toEqual([
          {
            clipId: 's2-1-v',
            title: '第二幕 · 镜1 草稿模型',
            requestedTicks: sec(3.48),
            appliedTicks: sec(2.03),
            unappliedSeconds: 1.45,
            reason: expect.stringContaining('原语动画'),
          },
        ]);
        // 3. 整幕原理模板叠加起止随之前移/缩短，并在 beatsNeedRealign 与 beatsNeedRealignDetails 中点名上报
        expect(plan.beatsNeedRealign).toEqual(['ov-act1']);
        expect(plan.beatsNeedRealignDetails).toEqual([
          {
            clipId: 'ov-act1',
            title: '第一幕 · 逐词解码与显存带宽',
            trackId: 'overlay',
            templateId: 'principle_timeline_bars',
            startSeconds: 0,
            endSeconds: 11.52,
          },
        ]);

        const card = createModificationCard(before, 'r4-occluded-sync', {
          summary: '被原理模板完全遮挡的主画放开动画钳位',
          commands: [...audioEdits, ...plan.commands],
          tunableParams: [],
          stagingScenePaths: [],
        });
        const after = new WorkHistoryEngine(before).acceptCard(card).baseWork;
        const ranges = allRanges(after);

        // 第 1 幕 3 个主画严格按旁白 + 原尾停顿（0.35s / 0.35s / 0.60s）收缩至 3.31s / 4.19s / 4.02s
        expect(ranges['s1-1-v']).toEqual([sec(0), sec(3.31)]);
        expect(ranges['s1-2-v']).toEqual([sec(3.31), sec(7.5)]);
        expect(ranges['s1-3-v']).toEqual([sec(7.5), sec(11.52)]);
        // 整幕原理模板叠加同步缩至 [0, 11.52s]
        expect(ranges['ov-act1']).toEqual([sec(0), sec(11.52)]);
        // 第 2 幕主画起点与旁白起点零漂移，s2-1-v 停在 5.00s（11.52 -> 16.52），s2-2-v 紧接 16.52
        expect(ranges['s2-1-v']).toEqual([sec(11.52), sec(16.52)]);
        expect(ranges['s2-2-v']).toEqual([sec(16.52), sec(26.3)]);
        for (const [mainId, voiceId] of [
          ['s1-1-v', 's1-1-n'],
          ['s1-2-v', 's1-2-n'],
          ['s1-3-v', 's1-3-n'],
          ['s2-1-v', 's2-1-n'],
          ['s2-2-v', 's2-2-n'],
        ] as const) {
          expect(ranges[mainId]?.[0]).toBe(ranges[voiceId]?.[0]);
        }
      });

      it('被遮挡但本就未触及动画下限的主画不列入 occlusionRelaxedMainClipIds；多段连续原理叠加可共同构成完全遮挡', () => {
        // 用两段首尾相接的满幅原理模板连续覆盖 s1-1-v (0..6.81) 与 s1-2-v (6.81..15.24)
        const before = buildRealActStructureWork([
          principleOverlay('ov-part-a', '原理前段', 0, 10, {
            templateId: 'principle_token_stream',
          }),
          principleOverlay('ov-part-b', '原理后段', 10, 15.24, {
            templateId: 'principle_formula_stage',
          }),
        ]);
        // s1-1-n 仅缩至 5.0s（期望主画 5.35s > 动作 3.50s，不触及动画下限）
        // s1-2-n 缩至 3.84s（期望主画 4.19s < 动作 6.69s，跨接两段原理模板仍算完全遮挡）
        const { voiced } = applyVoiceRipple(before, [
          ['s1-1-n', sec(5.0)],
          ['s1-2-n', sec(3.84)],
        ]);
        const plan = planVisualSyncToNarration(before, voiced, ['s1-1-n', 's1-2-n']);
        expect(plan.clampedMainClips).toEqual([]);
        expect(plan.occlusionRelaxedMainClipIds).toEqual(['s1-2-v']);
      });

      it.each([
        {
          name: '叠加只部分覆盖主画区间',
          overlay: principleOverlay('ov-partial', '部分覆盖', 0, 12, {
            templateId: 'principle_timeline_bars',
          }),
        },
        {
          name: '叠加 transform.opacity = 0.8（半透明）',
          overlay: principleOverlay('ov-translucent', '半透明', 0, 23.88, {
            templateId: 'principle_timeline_bars',
            transform: {
              x: 0,
              y: 0,
              width: 1,
              height: 1,
              rotationDegrees: 0,
              opacity: 0.8,
              blendMode: 'normal',
              fit: 'contain',
            },
          }),
        },
        {
          name: '叠加缩小（width = 0.5）',
          overlay: principleOverlay('ov-small', '缩小', 0, 23.88, {
            templateId: 'principle_timeline_bars',
            transform: {
              x: 0,
              y: 0,
              width: 0.5,
              height: 1,
              rotationDegrees: 0,
              opacity: 1,
              blendMode: 'normal',
              fit: 'contain',
            },
          }),
        },
        {
          name: '叠加 aspectOverrides["9:16"] 缩小（竖屏未完全遮挡）',
          overlay: principleOverlay('ov-portrait-small', '竖屏缩小', 0, 23.88, {
            templateId: 'principle_timeline_bars',
            aspectOverrides: { '9:16': { width: 0.8, x: 0.1 } },
          }),
        },
        {
          name: '舞台模板叠加（canvas_chapter_title）',
          overlay: principleOverlay('ov-stage', '舞台片头', 0, 23.88, {
            templateId: 'canvas_chapter_title',
          }),
        },
        {
          name: '无 templateId 的旧版/手写 custom_scene 叠加',
          overlay: principleOverlay('ov-no-tpl-id', '手写画面', 0, 23.88, {}),
        },
      ])('反例：$name 时主画仍保持原语动画钳位', ({ overlay }) => {
        const before = buildRealActStructureWork([overlay]);
        const { voiced } = applyVoiceRipple(before, [['s1-2-n', sec(3.84)]]);
        const plan = planVisualSyncToNarration(before, voiced, ['s1-2-n']);
        expect(plan.occlusionRelaxedMainClipIds).toEqual([]);
        expect(plan.clampedMainClips).toEqual([
          expect.objectContaining({
            clipId: 's1-2-v',
            title: '第一幕 · 镜2 显存带宽',
            unappliedSeconds: 2.5,
            reason: expect.stringContaining('原语动画'),
          }),
        ]);
      });

      it('被遮挡主画带转场或被跨片段挂靠节点时，转场与节点结构下限仍生效', () => {
        const mainWithCue = {
          ...titledPrimitiveWithAction('m1', '带节点主画', 0, 8, 7.0),
          cues: [{ id: 'cue-mid', label: '中段挂靠点', atTick: sec(4.5) }],
        };
        const anchoredBadge = {
          ...shot('badge', 0, sec(1)),
          anchor: { targetClipId: 'm1', cueId: 'cue-mid', offsetTicks: 0 },
        };
        const mainWithTransition = titledPrimitiveWithAction('m2', '带转场主画', 8, 16, 7.0);
        const mainNext = titledPrimitiveWithAction('m3', '后继主画', 14, 20, 2.0);
        const before = WorkDocumentSchema.parse({
          ...work(),
          transitions: [
            {
              id: 'tr-m2-m3',
              fromClipId: 'm2',
              toClipId: 'm3',
              kind: 'fade',
              durationTicks: sec(2.0),
            },
          ],
          tracks: [
            track('main', 'main', mainWithCue, mainWithTransition, mainNext),
            track(
              'voice',
              'voice',
              voice('v1', sec(0), sec(7.5)),
              voice('v2', sec(8), sec(15.5)),
              voice('v3', sec(15.5), sec(19.5)),
            ),
            track(
              'overlay',
              'overlay',
              principleOverlay('ov-all', '整段原理覆盖', 0, 20, {
                templateId: 'principle_matrix_grid',
              }),
              anchoredBadge,
            ),
          ],
        });
        // m1 期望缩到 2.5s（低于 cue 4.5s、远低于动画 7.0s）；m2 期望缩到 1.5s（低于转场 2.0s、远低于动画 7.0s）
        const { voiced } = applyVoiceRipple(before, [
          ['v1', sec(2.0)],
          ['v2', sec(1.0)],
        ]);
        const plan = planVisualSyncToNarration(before, voiced, ['v1', 'v2']);

        // 两者都因遮挡放开了 7.0s 动画下限而比原先多收缩了，但仍分别停在 cue(4.5s) 与转场(2.0s) 结构下限处
        expect(plan.occlusionRelaxedMainClipIds).toEqual(['m1', 'm2']);
        expect(plan.clampedMainClips).toEqual([
          expect.objectContaining({
            clipId: 'm1',
            title: '带节点主画',
            reason: expect.stringContaining('挂靠节点'),
          }),
          expect.objectContaining({
            clipId: 'm2',
            title: '带转场主画',
            reason: expect.stringContaining('转场'),
          }),
        ]);
        const after = plan.commands.reduce(
          (draft, command) => executeWorkCommand(draft, command, { source: 'agent' }),
          voiced,
        );
        const ranges = allRanges(after);
        expect(ranges['m1']).toEqual([sec(0), sec(4.5) + 1]);
        expect(ranges['m2']).toEqual([sec(4.5) + 1, sec(6.5) + 2]);
        expect(ranges['m3']).toEqual([sec(4.5) + 2, sec(10.5) + 2]);
        expect(after.transitions).toEqual(before.transitions);
      });
    });
  });
});
