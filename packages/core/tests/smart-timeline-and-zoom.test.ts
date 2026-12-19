import { EffectSpecSchema, NormalizedRectSchema, transitionWindow } from '@linetest/contracts';
import { expect, it, vi } from 'vitest';
import {
  allocateNonOverlappingTrack,
  buildSmartZoomEffect,
  executeProjectedCommand,
  planBulkStylePolish,
  planInlineTransition,
  resolveSmartZoomRegion,
  resolveTrackAppendTick,
  secToTicks,
  ticksToSec,
  type InlineTransitionInput,
} from '../src/index.js';
import { asset, clip, getClip, primitive, track, work } from './fixtures.js';

function shot(id: string, startTick: number, endTick: number) {
  return { ...clip(id, startTick, primitive), range: { startTick, endTick } };
}

it('秒只在边界处舍入到整数刻度，微秒精度的回读可还原原刻度', () => {
  expect(secToTicks(0.000025)).toBe(2);
  expect(secToTicks(1.234567)).toBe(74_074);
  expect(ticksToSec(1)).toBe(0.000017);
  for (const ticks of [0, 1, 2, 3_000, 59_999, 60_000, 74_074, 1_234_567_890]) {
    expect(secToTicks(ticksToSec(ticks))).toBe(ticks);
  }
  for (const invalid of [-0.000001, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => secToTicks(invalid)).toThrow();
    expect(() => ticksToSec(invalid)).toThrow();
  }
  expect(() => ticksToSec(0.5)).toThrow();
});

it('按解析后的最晚出点顺接，避碰时同样使用挂靠位置，允许首尾相接', () => {
  const attached = shot('attached', 0, 10_000);
  attached.anchor = { targetClipId: 'line', cueId: 'first', offsetTicks: -10 };
  const doc = work(
    track('v', 'voice', clip('line', 50_000)),
    track('a', 'overlay', attached, shot('earlier', 0, 20_000)),
    track('b', 'overlay'),
  );
  expect(resolveTrackAppendTick(doc, 'a')).toBe(60_000);
  expect(resolveTrackAppendTick(doc, 'b')).toBe(0);
  const idFactory = vi.fn(() => 'new');
  const allocate = (startTick: number, preferredTrackId: string) =>
    allocateNonOverlappingTrack({
      work: doc,
      kind: 'overlay',
      preferredTrackId,
      range: { startTick, endTick: startTick + 100 },
      idFactory,
    });
  expect(allocate(59_999, 'a')).toEqual({ trackId: 'b' });
  expect(allocate(60_000, 'a')).toEqual({ trackId: 'a' });
  expect(allocate(60_000, 'b')).toEqual({ trackId: 'b' });
  expect(allocate(60_000, 'v')).toEqual({ trackId: 'a' });
  expect(idFactory).not.toHaveBeenCalled();
});

it.each(['overlay', 'audio', 'voice', 'cue'] as const)('所有 %s 轨冲突时追加新轨', (kind) => {
  const doc = work(track('main', 'main'), track('a', kind, clip('x')), track('b', kind, clip('y')));
  const result = allocateNonOverlappingTrack({
    work: doc,
    kind,
    preferredTrackId: 'b',
    range: { startTick: 1, endTick: 200 },
    titlePrefix: '新轨',
    idFactory: () => 'c',
  });
  expect(result.trackId).toBe('c');
  const command = result.addTrackCommand;
  if (!command) throw new Error('缺少建轨命令');
  expect(executeProjectedCommand(doc, command).tracks.at(-1)).toEqual({
    ...track('c', kind),
    title: '新轨 3',
  });
  expect(doc.tracks).toHaveLength(3);
});

it('主画优先指定轨，其次首条主画，缺少主画才建轨', () => {
  const input = {
    kind: 'main' as const,
    range: { startTick: 0, endTick: 5 },
    idFactory: () => 'new',
    work: work(track('a', 'main', clip('a1')), track('b', 'main', clip('b1'))),
  };
  expect(allocateNonOverlappingTrack({ ...input, preferredTrackId: 'b' })).toEqual({
    trackId: 'b',
  });
  expect(allocateNonOverlappingTrack(input)).toEqual({ trackId: 'a' });
  expect(allocateNonOverlappingTrack({ ...input, work: work() }).addTrackCommand).toEqual({
    type: 'add_track',
    track: { id: 'new', kind: 'main', title: '主画 1' },
  });
});

const inline: InlineTransitionInput = { kind: 'fade', toClipId: 'b', idFactory: () => 'tx' };

it('首镜、同起点、跨轨和超过 50 毫秒的间隙都不自动配对', () => {
  const idFactory = vi.fn(inline.idFactory);
  for (const startTick of [0, 63_001]) {
    const doc = work(
      track('main', 'main', shot('a', 0, 60_000), clip('b', startTick)),
      track('other', 'main', shot('x', 100, 63_001)),
    );
    expect(planInlineTransition(doc, { ...inline, idFactory })).toEqual({ commands: [] });
    expect(planInlineTransition(doc, { ...inline, idFactory, fromClipId: 'x' }).commands).toEqual(
      [],
    );
  }
  expect(idFactory).not.toHaveBeenCalled();
  const edge = work(track('m', 'main', shot('a', 0, 60_000), clip('b', 63_000)));
  expect(planInlineTransition(edge, inline).commands).toHaveLength(1);
});

it('按挂靠后的可见顺序认领前镜，重音落在短后镜预留一帧后的窗口中点，J-cut 仍相对切点', () => {
  const next = shot('b', 0, 12_000);
  next.anchor = { targetClipId: 'line', cueId: 'second', offsetTicks: -55 };
  const doc = work(
    track('m', 'main', next, shot('prev', 20_000, 60_000), shot('first', 0, 20_000)),
    track('v', 'voice', clip('line', 60_000)),
  );
  expect(planInlineTransition(doc, { ...inline, toClipId: 'first' })).toEqual({ commands: [] });
  const plan = planInlineTransition(doc, { ...inline, durationSec: 5, audioLeadSec: 0.1 });
  expect(plan).toEqual({
    transitionStartTick: 60_000,
    sfxPeakTick: 64_749,
    commands: [
      {
        type: 'add_transition',
        transition: {
          fromClipId: 'prev',
          toClipId: 'b',
          id: 'tx',
          kind: 'fade',
          durationTicks: 12_000,
          audioOffsetTicks: -6_000,
        },
      },
    ],
  });
  const command = plan.commands[0];
  if (command?.type !== 'add_transition') throw Error('缺少转场命令');
  const window = transitionWindow(
    command.transition,
    { trackId: 'm', range: { startTick: 20000, endTick: 60000 } },
    { trackId: 'm', range: { startTick: 60000, endTick: 72000 } },
    doc.fps,
  );
  expect(window).toEqual({ startTick: 60000, endTick: 69497 });
  expect(plan.sfxPeakTick).toBe(
    Math.round(((window?.startTick ?? 0) + (window?.endTick ?? 0)) / 2),
  );
  expect(doc.transitions).toEqual([]);
});

it('已有转场沿用 ID 更新，L-cut 为正偏移，硬切移除且重复硬切无操作', () => {
  let doc = work(track('main', 'main', shot('a', 0, 60_000), shot('b', 60_000, 120_000)));
  doc.assets.push({
    ...asset,
    kind: 'audio',
    location: { kind: 'archived', path: 'assets/pop.wav' },
  });
  const add = planInlineTransition(doc, { ...inline, soundAssetId: asset.id });
  expect(add).toMatchObject({ transitionStartTick: 60_000, sfxPeakTick: 72_000 });
  for (const cmd of add.commands) doc = executeProjectedCommand(doc, cmd);
  const idFactory = vi.fn(() => 'unused');
  const update = planInlineTransition(doc, {
    ...inline,
    fromClipId: 'a',
    kind: 'push',
    direction: 'up',
    easing: 'spring',
    audioLeadSec: -0.2,
    idFactory,
  });
  expect(update.commands).toMatchObject([
    {
      type: 'update_transition',
      transition: {
        id: 'tx',
        kind: 'push',
        durationTicks: 24_000,
        audioOffsetTicks: 12_000,
        direction: 'up',
        easing: 'spring',
        soundAssetId: asset.id,
      },
    },
  ]);
  for (const cmd of update.commands) doc = executeProjectedCommand(doc, cmd);
  const cut = { ...inline, kind: 'cut' as const, idFactory };
  const remove = planInlineTransition(doc, cut);
  expect(remove.commands).toEqual([{ type: 'remove_transition', transitionId: 'tx' }]);
  for (const cmd of remove.commands) doc = executeProjectedCommand(doc, cmd);
  expect(planInlineTransition(doc, cut)).toEqual({ commands: [] });
  expect(idFactory).not.toHaveBeenCalled();
});

it('重叠转场从后镜入点开始，重音只取实际交集的中点', () => {
  const doc = work(track('m', 'main', shot('a', 0, 8_000), shot('b', 5_000, 60_000)));
  expect(planInlineTransition(doc, inline)).toMatchObject({
    transitionStartTick: 5_000,
    sfxPeakTick: 6_500,
    commands: [{ transition: { durationTicks: 8_000 } }],
  });
});

it('重叠长于指定转场时按转场时长对齐，奇数刻度的中点向后舍入', () => {
  const doc = work(track('m', 'main', shot('a', 0, 60_000), shot('b', 30_000, 90_000)));
  expect(
    planInlineTransition(doc, { ...inline, durationSec: 0.20002, audioLeadSec: -0.1 }),
  ).toMatchObject({
    transitionStartTick: 30_000,
    sfxPeakTick: 36_001,
    commands: [{ transition: { durationTicks: 12_001, audioOffsetTicks: 6_000 } }],
  });
});

it('批量只补未配置的主画转场，跳过定稿两端，调色保留微调且排除非视觉轨', () => {
  const locked = clip('c', 200);
  locked.locks.locked = true;
  const old = clip('d', 300);
  old.effects.push({
    id: 'old',
    kind: 'color_grade',
    range: { startTick: 0, endTick: 100 },
    preset: 'night_glow',
    exposure: 0.1,
  });
  const doc = work(
    track('m', 'main', clip('b', 100), clip('a'), locked, old, clip('e', 400), clip('f', 6_000)),
    track('overlay', 'overlay', clip('o1'), clip('o2', 100)),
    track('voice', 'voice', clip('v')),
    track('audio', 'audio', clip('music')),
    track('cue', 'cue', clip('note')),
  );
  doc.transitions.push({
    id: 'tx',
    kind: 'push',
    fromClipId: 'a',
    toClipId: 'b',
    durationTicks: 50,
  });
  let id = 0;
  const input = {
    idFactory: () => String(++id),
    defaultTransition: 'fade' as const,
    transitionDurationSec: 0.25,
    colorGrade: 'cinematic_teal' as const,
    gradeIntensity: 0,
  };
  const commands = planBulkStylePolish(doc, input);
  expect(commands).toHaveLength(8);
  expect(commands.filter((cmd) => cmd.type === 'update_effect')).toMatchObject([
    { clipId: 'd', effect: { id: 'old', exposure: 0.1 } },
  ]);
  // 通过导演的命令入口执行，覆盖 applyCommandToCopy 的契约和执行器的定稿检查。
  const result = commands.reduce(
    (draft, cmd) => executeProjectedCommand(draft, cmd, { source: 'agent' }),
    doc,
  );
  expect(result.transitions).toEqual([
    ...doc.transitions,
    { id: '1', fromClipId: 'd', toClipId: 'e', kind: 'fade', durationTicks: 100 },
  ]);
  for (const name of ['a', 'b', 'd', 'e', 'f', 'o1', 'o2']) {
    expect(getClip(result, name).effects).toMatchObject([
      {
        kind: 'color_grade',
        range: { startTick: 0, endTick: 100 },
        preset: 'cinematic_teal',
        intensity: 0,
      },
    ]);
  }
  for (const name of ['c', 'v', 'music', 'note']) {
    expect(getClip(result, name)).toEqual(getClip(doc, name));
  }
  expect(getClip(doc, 'a').effects).toEqual([]);
  expect(
    planBulkStylePolish(result, { defaultTransition: 'wipe', idFactory: input.idFactory }),
  ).toEqual([]);
});

it('已有调色或其目标元素单独定稿时，批量调色仍能落在其他镜头', () => {
  const fixed = clip('fixed', 0, primitive);
  fixed.effects.push({
    id: 'grade',
    kind: 'color_grade',
    preset: 'night_glow',
    targetElementId: 'eq',
    range: { startTick: 0, endTick: 100 },
  });
  for (const lockedId of ['grade', 'eq']) {
    fixed.locks.elementIds = [lockedId];
    const doc = work(track('m', 'main', fixed, clip('free', 100, primitive)));
    const commands = planBulkStylePolish(doc, { colorGrade: 'fuji_fresh', idFactory: () => 'new' });
    expect(commands).toMatchObject([{ type: 'add_effect', clipId: 'free' }]);
  }
});

const composition = {
  faces: [
    { x: 0.4, y: 0.25, width: 0.1, height: 0.1, confidence: 1 },
    { x: 0.2, y: 0.25, width: 0.2, height: 0.2, confidence: 0.6 },
    { x: 0.8, y: 0, width: 0.2, height: 0.2, confidence: 0.9 },
  ],
  subjects: [
    { x: 0.75, y: 0.75, width: 0.2, height: 0.2, confidence: 1, category: 'cat' },
    { x: 0, y: 0.5, width: 0.6, height: 0.5, confidence: 0.7, category: 'person' },
  ],
};

it('优先最大人脸，同面积按置信度选择，保留边缘留白，指定主体时绕过人脸', () => {
  const face = { x: 0.55, y: 0, width: 0.45, height: 0.45 };
  expect(resolveSmartZoomRegion(undefined, composition)).toEqual(face);
  expect(resolveSmartZoomRegion('face', composition)).toEqual(face);
  const subject = { x: 0, y: 0.5, width: 0.6, height: 0.5 };
  expect(resolveSmartZoomRegion('subject', composition)).toEqual(subject);
  expect(resolveSmartZoomRegion('face', { ...composition, faces: [] })).toEqual(subject);
  const center = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
  expect(resolveSmartZoomRegion('center', composition)).toEqual(center);
  expect(resolveSmartZoomRegion('face', { faces: [], subjects: [] })).toEqual(center);
  expect(resolveSmartZoomRegion(undefined, null)).toEqual(center);
});

it('手选框保留有效坐标，越界与退化框钳位成合法非空矩形', () => {
  const target = { x: 0.2, y: 0.1, width: 0.1, height: 0.35 };
  expect(resolveSmartZoomRegion(target, composition)).toEqual(target);
  const clamped = resolveSmartZoomRegion({ x: 1.2, y: -1, width: 0, height: 2 });
  expect(NormalizedRectSchema.parse(clamped)).toEqual(clamped);
  expect(clamped.y).toBe(0);
  expect(clamped.height).toBe(1);
});

it.each([
  ['ken_burns', 1.06, 0.5, 0],
  ['punch_in', 1.08, 0, 0],
  ['in_out', 1.25, 0.22, 0.22],
] as const)('%s 生成合法的片段局部推近特效', (mode, scale, enterFraction, exitFraction) => {
  const effect = buildSmartZoomEffect({
    id: 'zoom',
    durationTicks: 60_000,
    startOffsetTicks: 10_000,
    composition,
    mode,
  });
  expect(EffectSpecSchema.parse(effect)).toEqual({
    id: 'zoom',
    kind: 'zoom',
    range: { startTick: 10_000, endTick: 70_000 },
    region: resolveSmartZoomRegion('face', composition),
    scale,
    enterFraction,
    exitFraction,
    easing: 'smooth',
  });
});

it('缺省使用缓推并接受自选倍率与缓动，拒绝非法时间与倍率', () => {
  const input = { id: 'zoom', durationTicks: 100 };
  expect(buildSmartZoomEffect({ ...input, scale: 1.2, easing: 'linear' })).toMatchObject({
    scale: 1.2,
    easing: 'linear',
    enterFraction: 0.5,
    exitFraction: 0,
  });
  expect(() => buildSmartZoomEffect({ ...input, startOffsetTicks: -1 })).toThrow();
  expect(() => buildSmartZoomEffect({ ...input, durationTicks: 0 })).toThrow();
  expect(() => buildSmartZoomEffect({ ...input, scale: 0 })).toThrow();
});
