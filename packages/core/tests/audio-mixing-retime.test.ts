import {
  ProposedCommandSchema,
  type AssetRecord,
  type NarrationRetimeStrategy,
  type Track,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { describe, expect, it } from 'vitest';
import {
  applyPronunciationDict,
  createModificationCard,
  effectiveTrackGainDb,
  evaluateProposalLocks,
  executeWorkCommand,
  isTrackAudible,
  planNarrationRetime,
  resolveTimeline,
  stripSubtitleHighlightMarkers,
  WorkHistoryEngine,
} from '../src/index.js';
import { commandLockConflicts } from '../src/commands/command-locks.js';
import { asset, clip, getClip, narration, track, work } from './fixtures.js';

const rule = { id: 'cache', term: 'Cache', reading: '缓存' };
const playback = { mode: 'play', speed: 1.5, reverse: true, loop: true } as const;
const trackAudioCommand = {
  type: 'set_track_audio',
  trackId: 'voice',
  muted: true,
  solo: true,
  gainDb: -3,
} as const;
const mediaCommand = {
  type: 'set_media_playback',
  clipId: 'video',
  takeId: 'media',
  playback,
} as const;

function mixingWork(): WorkDocument {
  const video = clip('video', 0);
  const base = work(track('main', 'main', video), track('voice', 'voice'));
  return executeWorkCommand(
    { ...base, assets: [asset] },
    {
      type: 'add_take',
      clipId: video.id,
      take: {
        id: 'media',
        label: '视频备选',
        payload: {
          kind: 'media',
          assetId: asset.id,
          stream: 'visual',
          sourceRange: { startTick: 20, endTick: 120 },
          implicitPlaybackOrigin: { offsetTicks: 20, durationTicks: 150 },
        },
      },
    },
  );
}

describe('创作者与提案共享的音频命令', () => {
  const cases: [WorkCommand, (work: WorkDocument) => unknown, unknown][] = [
    [
      trackAudioCommand,
      (doc) => doc.tracks.find(({ id }) => id === 'voice'),
      { ...track('voice', 'voice'), muted: true, solo: true, gainDb: -3 },
    ],
    [
      { type: 'set_audio_mix', audioMix: { duckingEnabled: false, duckingGainDb: -14 } },
      (doc) => doc.audioMix,
      { duckingEnabled: false, duckingGainDb: -14 },
    ],
    [{ type: 'set_pronunciation_dict', rules: [rule] }, (doc) => doc.pronunciationDict, [rule]],
    [
      mediaCommand,
      (doc) => getClip(doc, 'video').takes.find(({ id }) => id === 'media')?.payload,
      {
        kind: 'media',
        assetId: asset.id,
        stream: 'visual',
        sourceRange: { startTick: 20, endTick: 120 },
        playback,
      },
    ],
  ];

  it.each(cases)('$type 执行后可撤销和重做', (command, readSetting, expected) => {
    const original = mixingWork();
    const edited = new WorkHistoryEngine(original).execute(command);
    const undone = edited.undo();
    expect(readSetting(edited.baseWork)).toEqual(expected);
    expect(undone.baseWork).toStrictEqual(original);
    expect(undone.redo().baseWork).toStrictEqual(edited.baseWork);
    expect(executeWorkCommand(original, command, { source: 'agent' })).toStrictEqual(
      edited.baseWork,
    );
  });

  it('局部混音更新保留缺省和显式 undefined 的字段', () => {
    const initial = executeWorkCommand(mixingWork(), trackAudioCommand);
    const next = executeWorkCommand(initial, {
      type: 'set_track_audio',
      trackId: 'voice',
      muted: false,
      solo: undefined,
    });
    expect(next.tracks.find(({ id }) => id === 'voice')).toMatchObject({
      muted: false,
      solo: true,
      gainDb: -3,
    });
    expect(() =>
      executeWorkCommand(next, { type: 'set_track_audio', trackId: 'absent', gainDb: 0 }),
    ).toThrow(/absent/);
  });

  it('恢复默认播放时删除播放字段，且只修改指定媒体候选', () => {
    const edited = executeWorkCommand(mixingWork(), mediaCommand);
    const reset = executeWorkCommand(edited, {
      type: 'set_media_playback',
      clipId: 'video',
      takeId: 'media',
    });
    expect(
      getClip(reset, 'video').takes.find(({ id }) => id === 'media')?.payload,
    ).not.toHaveProperty('playback');
    expect(getClip(reset, 'video').activeTakeId).toBe('a');
    expect(getClip(reset, 'video').takes[0]?.payload).toEqual(narration);
    expect(() => executeWorkCommand(reset, { ...mediaCommand, takeId: 'a' })).toThrow(/媒体候选/);
    expect(() => executeWorkCommand(reset, { ...mediaCommand, takeId: 'absent' })).toThrow(
      /absent/,
    );
  });

  it('定稿锁保护媒体备选的播放设置', () => {
    const locked = new WorkHistoryEngine(mixingWork()).execute({
      type: 'lock_clip',
      clipId: 'video',
    });
    expect(() => locked.execute(mediaCommand)).toThrow(/定稿锁 video/);
    expect(() => executeWorkCommand(locked.baseWork, mediaCommand, { source: 'agent' })).toThrow(
      /定稿锁 video/,
    );
    expect(locked.undoStack).toHaveLength(1);
    expect(locked.baseWork).toEqual(
      executeWorkCommand(mixingWork(), { type: 'lock_clip', clipId: 'video' }),
    );
  });
});

describe('循环音频裁剪', () => {
  const loop = { mode: 'play', speed: 1, reverse: false, loop: true } as const;
  const sourceRange = { startTick: 60_000, endTick: 180_000 };

  it.each([
    ['显式源区间', sourceRange, 240_000, 60_000, 120_000],
    ['素材登记时长', undefined, 120_000, 60_000, 120_000],
    ['待解码源尾', undefined, undefined, 180_000, undefined],
  ] as const)('%s 在拆分及后续裁剪时保留循环累计相位', (_, range, length, offset, carry) => {
    const audio: AssetRecord = {
      ...asset,
      kind: 'audio',
      location: { kind: 'archived', path: 'assets/loop.wav' },
      durationTicks: length,
    };
    const bgm = clip('bgm', 30_000, {
      kind: 'media',
      assetId: audio.id,
      stream: 'audio',
      playback: loop,
      sourceRange: range,
    });
    bgm.range.endTick = 330_000;
    const initial = {
      ...work(track('main', 'main')),
      tracks: [track('main', 'main'), track('bgm', 'audio', bgm)],
      assets: [audio],
    };
    const split = executeWorkCommand(initial, {
      type: 'split_clip',
      clipId: 'bgm',
      newClipId: 'right',
      atTick: 210_000,
    });
    function payload(doc: WorkDocument, id: string) {
      const value = getClip(doc, id).takes[0]?.payload;
      if (value?.kind !== 'media') throw Error('缺少音频候选');
      return value;
    }
    expect(payload(split, 'bgm')).not.toHaveProperty('loopOffsetTicks');
    const right = payload(split, 'right');
    expect(right.sourceRange).toEqual(range);
    expect(right.loopOffsetTicks).toBe(offset);
    expect(right.loopOffsetCarryTicks).toBe(carry);
    const trimmed = executeWorkCommand(split, {
      type: 'trim_clip',
      clipId: 'right',
      range: { startTick: 270_000, endTick: 300_000 },
    });
    expect(payload(trimmed, 'right').loopOffsetTicks).toBe(carry === undefined ? 240_000 : 0);
    expect(payload(trimmed, 'right').loopOffsetCarryTicks).toBe(
      carry === undefined ? undefined : 240_000,
    );
    for (const playback of [
      { ...loop, loop: false },
      { mode: 'freeze', sourceFrame: 0 },
      undefined,
    ] as const) {
      const reset = executeWorkCommand(trimmed, {
        type: 'set_media_playback',
        clipId: 'right',
        takeId: 'a',
        playback,
      });
      expect(payload(reset, 'right')).not.toHaveProperty('loopOffsetTicks');
      expect(payload(reset, 'right')).not.toHaveProperty('loopOffsetCarryTicks');
    }
  });
});

describe('配音文本', () => {
  it('只剥离有效的字幕高亮标记', () => {
    expect(stripSubtitleHighlightMarkers('2 * 3，**甲**、**乙**，****，**没结束')).toBe(
      '2 * 3，甲、乙，****，**没结束',
    );
    expect(stripSubtitleHighlightMarkers('** **\n**换\n行**')).toBe('** **\n**换\n行**');
  });

  it('按字面与大小写匹配，同一位置长词优先，读音不参与二次替换', () => {
    const rules = [
      { id: 'c', term: 'C', reading: '西', caseSensitive: true },
      { id: 'cpp', term: 'C++', reading: 'C 加加' },
      { id: 'version', term: 'v1.2', reading: '$&一二', caseSensitive: true },
      rule,
      { id: 'cache-later', term: 'CACHE', reading: '后备读音' },
    ];
    expect(applyPronunciationDict('C++ c++ C c，v1.2 v1x2 V1.2，cache CACHE', rules)).toBe(
      'C 加加 C 加加 西 c，$&一二 v1x2 V1.2，缓存 缓存',
    );
    expect(applyPronunciationDict('原稿')).toBe('原稿');
  });
});

describe('轨道发声与有效增益', () => {
  const voice = track('voice', 'voice');
  const music = { ...track('music', 'audio'), gainDb: -8 };
  const effects = { ...track('effects', 'audio'), gainDb: 3 };
  const main = { ...track('main', 'main'), solo: true };
  const cases: [string, Track[], (number | null)[]][] = [
    ['默认发声，画面轨不参与', [voice, music, effects], [0, -8, 3]],
    ['单轨静音', [{ ...voice, muted: true }, music, effects], [null, -8, 3]],
    ['单轨独奏', [voice, { ...music, solo: true }, effects], [null, -8, null]],
    ['独奏轨自身静音', [voice, { ...music, solo: true, muted: true }, effects], [null, null, null]],
    ['多轨独奏', [{ ...voice, solo: true }, music, { ...effects, solo: true }], [0, null, 3]],
    [
      '独奏中部分静音',
      [{ ...voice, solo: true }, { ...music, solo: true, muted: true }, effects],
      [0, null, null],
    ],
  ];

  it.each(cases)('%s', (_label, audioTracks, expected) => {
    const tracks = [...audioTracks, main];
    const ids = ['voice', 'music', 'effects', 'main', 'absent'];
    const gains = [...expected, null, null];
    expect(ids.map((id) => isTrackAudible(tracks, id))).toEqual(gains.map((gain) => gain !== null));
    expect(ids.map((id) => effectiveTrackGainDb(tracks, id))).toEqual(gains);
  });
});

describe('轨道混音的定稿保护', () => {
  const locked = (id: string, startTick: number) => ({
    ...clip(id, startTick),
    locks: { locked: true, elementIds: [] },
  });
  const original = work(
    track('main', 'main', locked('shot', 0)),
    track('voice', 'voice', locked('voice-a', 0), locked('voice-b', 120)),
    track('music', 'audio', locked('music', 0), clip('music-unlocked', 120)),
    track('fx', 'audio'),
  );
  const cases: [string, WorkCommand, string[]][] = [
    [
      '静音人声',
      { type: 'set_track_audio', trackId: 'voice', muted: true },
      ['voice-a', 'voice-b'],
    ],
    [
      '独奏其他轨',
      { type: 'set_track_audio', trackId: 'fx', solo: true },
      ['voice-a', 'voice-b', 'music'],
    ],
    ['降低底乐增益', { type: 'set_track_audio', trackId: 'music', gainDb: -3 }, ['music']],
    [
      '改变闪避深度',
      { type: 'set_audio_mix', audioMix: { duckingEnabled: true, duckingGainDb: -14 } },
      ['music'],
    ],
    [
      '关闭闪避',
      { type: 'set_audio_mix', audioMix: { duckingEnabled: false, duckingGainDb: -10 } },
      ['music'],
    ],
  ];

  it.each(cases)('%s 拦截编辑和修改卡，报告每个受影响的定稿片段', (_label, command, ids) => {
    const conflicts = ids.map((clipId) => ({ clipId }));
    expect(commandLockConflicts(original, command)).toEqual(conflicts);
    expect(() => executeWorkCommand(original, command, { source: 'agent' })).toThrow(/定稿锁/);
    const card = createModificationCard(original, 'mix', {
      summary: '调整混音',
      commands: [ProposedCommandSchema.parse(command)],
      tunableParams: [],
      stagingScenePaths: [],
    });
    expect(card.status).toBe('blocked_by_lock');
    expect(evaluateProposalLocks(original, card)).toEqual(
      conflicts.map((conflict) => ({ ...conflict, commandIndex: 0 })),
    );
    expect(() => new WorkHistoryEngine(original).acceptCard(card)).toThrow(/定稿锁/);
  });

  it('有效增益和闪避未变时允许写入等效设置', () => {
    const commands = [
      { type: 'set_track_audio', trackId: 'voice', gainDb: 0 },
      { type: 'set_audio_mix', audioMix: { duckingEnabled: true, duckingGainDb: -10 } },
    ] as const;
    for (const command of commands) {
      expect(commandLockConflicts(original, command)).toEqual([]);
    }
    expect(
      createModificationCard(original, 'no-change', {
        summary: '写入显式混音默认值',
        commands: [...commands],
        tunableParams: [],
        stagingScenePaths: [],
      }).status,
    ).toBe('pending');
  });
});

describe('旁白重配排时', () => {
  const target = clip('target', 100);
  const second = clip('second', 220);
  const third = clip('third', 390);
  const fourth = clip('fourth', 510);
  const fixed = clip('fixed', 0);
  const unrelated = clip('music', 240);
  const original = work(
    track('voice', 'voice', third, fixed, target, fourth, second),
    track('music', 'audio', unrelated),
  );

  function applyRetime(doc: WorkDocument, duration: number, commands: WorkCommand[]) {
    const resolved = resolveTimeline(doc).clips.find(({ clipId }) => clipId === target.id);
    if (!resolved) throw new Error('缺少重配目标');
    const { startTick } = resolved.range;
    const edits: WorkCommand[] = [
      ...commands,
      { type: 'trim_clip', clipId: target.id, range: { startTick, endTick: startTick + duration } },
    ];
    const card = createModificationCard(doc, 'retime', {
      summary: '旁白重配',
      commands: edits.map((command) => ProposedCommandSchema.parse(command)),
      tunableParams: [],
      stagingScenePaths: [],
    });
    const history = new WorkHistoryEngine(doc).acceptCard(card);
    const next = edits.reduce((current, command) => executeWorkCommand(current, command), doc);
    expect(history.baseWork).toEqual(next);
    const ranges = resolveTimeline(next)
      .clips.filter(({ trackId }) => trackId === 'voice')
      .sort((a, b) => a.range.startTick - b.range.startTick);
    for (const [index, { range }] of ranges.entries()) {
      expect(range.startTick).toBeGreaterThanOrEqual(ranges[index - 1]?.range.endTick ?? 0);
    }
    return ranges.map(({ clipId, range }) => [clipId, range.startTick]);
  }

  it('顺延保留每段停顿，仅调整目标同轨的后续片段', () => {
    const plan = planNarrationRetime(original, target.id, 150, 'ripple');
    expect(plan.commands.map((command) => command.type)).toEqual([
      'move_clip',
      'move_clip',
      'move_clip',
    ]);
    expect(
      plan.commands.every((command) => command.type === 'move_clip' && command.trackId === 'voice'),
    ).toBe(true);
    expect(plan.totalDeltaTicks).toBe(50);
    expect(plan.blockedByLockedClipIds).toEqual([]);
    expect(applyRetime(original, 150, plan.commands)).toEqual([
      ['fixed', 0],
      ['target', 100],
      ['second', 270],
      ['third', 440],
      ['fourth', 560],
    ]);
    expect(original).toEqual(
      work(
        track('voice', 'voice', third, fixed, target, fourth, second),
        track('music', 'audio', unrelated),
      ),
    );
  });

  it('压缩后续停顿，空白充足时后半段不动', () => {
    const plan = planNarrationRetime(original, target.id, 150, 'compress_gaps');
    expect(plan.commands).toEqual([
      { type: 'move_clip', clipId: 'second', trackId: 'voice', startTick: 250 },
    ]);
    expect(applyRetime(original, 150, plan.commands)).toEqual([
      ['fixed', 0],
      ['target', 100],
      ['second', 250],
      ['third', 390],
      ['fourth', 510],
    ]);
  });

  it('空白不够时，只顺延剩余溢出量', () => {
    const plan = planNarrationRetime(original, target.id, 230, 'compress_gaps');
    expect(applyRetime(original, 230, plan.commands)).toEqual([
      ['fixed', 0],
      ['target', 100],
      ['second', 330],
      ['third', 430],
      ['fourth', 530],
    ]);
  });

  it.each(['ripple', 'compress_gaps'] as const)(
    '%s 遇到必须移动的定稿段时不返回部分命令',
    (strategy) => {
      const locked = executeWorkCommand(original, { type: 'lock_clip', clipId: 'third' });
      expect(planNarrationRetime(locked, target.id, 230, strategy)).toEqual({
        commands: [],
        blockedByLockedClipIds: ['third'],
        totalDeltaTicks: 130,
      });
      if (strategy === 'compress_gaps') {
        const enoughSpace = planNarrationRetime(locked, target.id, 150, strategy);
        expect(enoughSpace.blockedByLockedClipIds).toEqual([]);
        expect(applyRetime(locked, 150, enoughSpace.commands).at(-2)).toEqual(['third', 390]);
      }
    },
  );

  it('计算挂靠后的真实入点，继承的位移只应用一次', () => {
    const anchored = {
      ...third,
      range: { startTick: 7, endTick: 107 },
      anchor: { targetClipId: 'second', cueId: 'first', offsetTicks: 160 },
    };
    const doc = work(track('voice', 'voice', anchored, target, second));
    const ripple = planNarrationRetime(doc, target.id, 150, 'ripple');
    expect(ripple.commands).toEqual([
      { type: 'move_clip', clipId: 'second', trackId: 'voice', startTick: 270 },
    ]);
    expect(applyRetime(doc, 150, ripple.commands)).toEqual([
      ['target', 100],
      ['second', 270],
      ['third', 440],
    ]);
    const compressed = planNarrationRetime(doc, target.id, 150, 'compress_gaps');
    expect(applyRetime(doc, 150, compressed.commands)).toEqual([
      ['target', 100],
      ['second', 250],
      ['third', 390],
    ]);
  });

  it('报告跨轨词锚引发的定稿冲突', () => {
    const follower = {
      ...clip('overlay'),
      anchor: { targetClipId: 'second', cueId: 'first', offsetTicks: 0 },
    };
    const doc = work(
      track('voice', 'voice', target, second),
      track('overlay', 'overlay', follower),
    );
    const locked = executeWorkCommand(doc, { type: 'lock_clip', clipId: 'overlay' });
    expect(planNarrationRetime(locked, target.id, 150, 'ripple')).toEqual({
      commands: [],
      blockedByLockedClipIds: ['overlay'],
      totalDeltaTicks: 50,
    });
  });

  it('ripple 变短时整体前移收拢空白，保留每段原有停顿且不影响前段和其他轨', () => {
    const plan = planNarrationRetime(original, target.id, 80, 'ripple');
    expect(plan.commands).toEqual([
      { type: 'move_clip', clipId: 'third', trackId: 'voice', startTick: 370 },
      { type: 'move_clip', clipId: 'fourth', trackId: 'voice', startTick: 490 },
      { type: 'move_clip', clipId: 'second', trackId: 'voice', startTick: 200 },
    ]);
    expect(plan.totalDeltaTicks).toBe(-20);
    expect(plan.blockedByLockedClipIds).toEqual([]);
    expect(applyRetime(original, 80, plan.commands)).toEqual([
      ['fixed', 0],
      ['target', 100],
      ['second', 200],
      ['third', 370],
      ['fourth', 490],
    ]);
    expect(original.tracks.find(({ id }) => id === 'music')?.clips[0]?.range).toEqual({
      startTick: 240,
      endTick: 340,
    });
  });

  it('ripple 变短时继承挂靠位移不重复发命令，遇定稿或跨轨词锚定稿整组拦截', () => {
    const anchored = {
      ...third,
      range: { startTick: 7, endTick: 107 },
      anchor: { targetClipId: 'second', cueId: 'first', offsetTicks: 160 },
    };
    const follower = {
      ...clip('overlay'),
      anchor: { targetClipId: 'second', cueId: 'first', offsetTicks: 0 },
    };
    const doc = work(
      track('voice', 'voice', anchored, target, second),
      track('overlay', 'overlay', follower),
    );
    const shrink = planNarrationRetime(doc, target.id, 60, 'ripple');
    expect(shrink.commands).toEqual([
      { type: 'move_clip', clipId: 'second', trackId: 'voice', startTick: 180 },
    ]);
    expect(shrink.totalDeltaTicks).toBe(-40);
    expect(applyRetime(doc, 60, shrink.commands)).toEqual([
      ['target', 100],
      ['second', 180],
      ['third', 350],
    ]);
    const lockedSelf = executeWorkCommand(original, { type: 'lock_clip', clipId: 'third' });
    expect(planNarrationRetime(lockedSelf, target.id, 80, 'ripple')).toEqual({
      commands: [],
      blockedByLockedClipIds: ['third'],
      totalDeltaTicks: -20,
    });
    const lockedOverlay = executeWorkCommand(doc, { type: 'lock_clip', clipId: 'overlay' });
    expect(planNarrationRetime(lockedOverlay, target.id, 60, 'ripple')).toEqual({
      commands: [],
      blockedByLockedClipIds: ['overlay'],
      totalDeltaTicks: -40,
    });
  });

  const noMoveCases: [NarrationRetimeStrategy, number][] = [
    ['compress_gaps', 80],
    ['ripple', 100],
    ['ripple', 120],
  ];
  it.each(noMoveCases)('%s 在时长为 %i 时保持后续片段位置', (strategy, duration) => {
    const plan = planNarrationRetime(original, target.id, duration, strategy);
    expect(plan).toEqual({
      commands: [],
      blockedByLockedClipIds: [],
      totalDeltaTicks: duration - 100,
    });
    expect(applyRetime(original, duration, plan.commands)).toEqual([
      ['fixed', 0],
      ['target', 100],
      ['second', 220],
      ['third', 390],
      ['fourth', 510],
    ]);
  });

  it('拒绝无效目标及非正整数时长，并报告已定稿的旁白目标', () => {
    expect(() => planNarrationRetime(original, 'absent', 110, 'ripple')).toThrow(/absent/);
    expect(() => planNarrationRetime(mixingWork(), 'video', 0, 'ripple')).toThrow(/正整数/);
    expect(() => planNarrationRetime(original, target.id, 1.5, 'ripple')).toThrow(/正整数/);
    const media = executeWorkCommand(mixingWork(), {
      type: 'switch_take',
      clipId: 'video',
      takeId: 'media',
    });
    expect(() => planNarrationRetime(media, 'video', 110, 'ripple')).toThrow(/旁白候选/);
    const locked = executeWorkCommand(original, { type: 'lock_clip', clipId: target.id });
    expect(planNarrationRetime(locked, target.id, 80, 'ripple').blockedByLockedClipIds).toEqual([
      target.id,
    ]);
  });
});
