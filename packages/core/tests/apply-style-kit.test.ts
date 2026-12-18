import { expect, it } from 'vitest';
import {
  EditProposalSchema,
  WORK_VISUAL_THEME_PRESETS,
  type ApplyStyleKitCommand,
  type WorkDocument,
} from '@linetest/contracts';
import {
  acceptModificationCard,
  assertCardRestoreLocks,
  createModificationCard,
  evaluateProposalLocks,
  executeWorkCommand,
  previewModificationCard,
  reconcilePendingCards,
} from '../src/index.js';
import { asset, clip, getClip, primitive, track, work } from './fixtures.js';

const style: ApplyStyleKitCommand = {
  type: 'apply_style_kit',
  styleKitId: 'style_deep_space',
  visualTheme: WORK_VISUAL_THEME_PRESETS[0].theme,
};
const audioMix = { duckingEnabled: true, duckingGainDb: -16 };
const preferredTransition = { type: 'fade', durationTicks: 20 } as const;

function timeline() {
  const doc = work(
    track('main', 'main', ...['a', 'b', 'c', 'd'].map((id, i) => clip(id, i * 100, primitive))),
  );
  doc.transitions = ['a', 'b', 'c'].map((id, index) => ({
    id,
    fromClipId: id,
    toClipId: 'bcd'.charAt(index),
    kind: 'slide',
    durationTicks: 10,
    direction: 'left',
    easing: 'snappy',
    audioOffsetTicks: 1,
  }));
  return doc;
}

function propose(doc: WorkDocument, command: ApplyStyleKitCommand) {
  return createModificationCard(
    doc,
    'kit',
    EditProposalSchema.parse({ summary: '换肤', commands: [command] }),
  );
}

function expectBlocked(doc: WorkDocument, command: ApplyStyleKitCommand, ids: string[]) {
  const before = structuredClone(doc);
  const card = propose(doc, command);
  expect(card.status).toBe('blocked_by_lock');
  expect(evaluateProposalLocks(doc, card)).toEqual(
    ids.map((clipId) => ({ commandIndex: 0, clipId })),
  );
  expect(() => executeWorkCommand(doc, command)).toThrow(/定稿锁/);
  expect(() => acceptModificationCard(doc, card)).toThrow(/定稿/);
  expect(doc).toEqual(before);
}

it('换肤卡试看与接受一致，保留创作指导和转场的独立参数，不污染原作品', () => {
  const doc = timeline();
  const guide = { id: 'demo', name: '慢节奏', description: '旅行', body: '保留环境音' };
  doc.templateContext = { guide, styleKitId: 'style_warm_editorial' };
  const before = structuredClone(doc);
  const card = propose(doc, { ...style, audioMix, preferredTransition });
  expect(card.status).toBe('pending');
  const preview = previewModificationCard(doc, card).work;
  const next = acceptModificationCard(doc, card);
  expect(next).toEqual(preview);
  expect(next).toEqual({
    ...doc,
    visualTheme: style.visualTheme,
    templateContext: { guide, styleKitId: style.styleKitId },
    audioMix,
    transitions: doc.transitions.map((transition) => ({
      ...transition,
      kind: 'fade',
      durationTicks: 20,
    })),
  });
  expect(doc).toEqual(before);
});

it('旧作品首次换肤只写入指定的值，不重建转场或覆盖混音', () => {
  const doc = { ...timeline(), audioMix };
  expect(executeWorkCommand(doc, style, { source: 'agent' })).toEqual({
    ...doc,
    visualTheme: style.visualTheme,
    templateContext: { styleKitId: style.styleKitId },
  });
});

it('定稿画面、字幕与音轨上的画面或旁白候选均阻挡换肤，跳过转场也不能绕过', () => {
  const scene = clip('画件', 0, { kind: 'custom_scene', path: 'scenes/scene.ts', props: {} });
  const doc = work(
    track('main', 'main', clip('原语', 0, primitive)),
    track('cue', 'cue', clip('字幕')),
    track('voice', 'voice', clip('旁白')),
    track('audio', 'audio', scene, clip('解说', 100), clip('图形', 200, primitive)),
  );
  const ids = ['原语', '字幕', '旁白', '画件', '解说', '图形'];
  for (const id of ids) getClip(doc, id).locks.locked = true;
  expectBlocked(doc, { ...style, preferredTransition, skipLockedTransitions: true }, ids);
  const subtitleOnly = { ...doc.visualTheme, subtitleStyle: 'pill' } as const;
  expectBlocked(doc, { ...style, visualTheme: subtitleOnly }, ids);
  // 相同的共享主题改动也不能通过旧命令绕开锁。
  expect(() =>
    executeWorkCommand(doc, { type: 'set_visual_theme', visualTheme: subtitleOnly }),
  ).toThrow(/定稿/);
});

it('键顺序不同的同值主题与未变化的转场不误报，风格来源仍可更新', () => {
  const doc = timeline();
  getClip(doc, 'b').locks.locked = true;
  const { background, ...rest } = doc.visualTheme;
  const command = {
    ...style,
    visualTheme: { ...rest, background },
    preferredTransition: { type: 'slide', durationTicks: 10 } as const,
  };
  expect(propose(doc, command).status).toBe('pending');
  expect(executeWorkCommand(doc, command).templateContext?.styleKitId).toBe(style.styleKitId);
});

it.each([
  { type: 'fade', durationTicks: 10 },
  { type: 'slide', durationTicks: 20 },
] as const)('仅转场类型或时长改变都检查两端锁，并对相邻转场去重 %o', (transition) => {
  const doc = timeline();
  for (const id of ['a', 'b', 'd']) getClip(doc, id).locks.locked = true;
  expectBlocked(doc, { ...style, visualTheme: doc.visualTheme, preferredTransition: transition }, [
    'a',
    'b',
    'd',
  ]);
});

it('显式跳过任一端定稿的转场，其余转场照常替换', () => {
  const doc = timeline();
  getClip(doc, 'b').locks.locked = true;
  const command = {
    ...style,
    visualTheme: doc.visualTheme,
    preferredTransition,
    skipLockedTransitions: true,
  };
  const next = acceptModificationCard(doc, propose(doc, command));
  expect(next.transitions).toEqual([
    doc.transitions[0],
    doc.transitions[1],
    { ...doc.transitions[2], kind: 'fade', durationTicks: 20 },
  ]);
  expectBlocked(doc, { ...command, visualTheme: style.visualTheme }, ['b']);
});

it('锁定纯音频不阻挡换色，改变实际闪避强度或关闭闪避会阻挡整卡', () => {
  const doc = work(track('music', 'audio'));
  doc.assets = [{ ...asset, kind: 'audio' }];
  const music = clip('音乐', 0, { kind: 'media', stream: 'audio', assetId: asset.id });
  music.locks.locked = true;
  doc.tracks = [track('music', 'audio', music)];
  expect(propose(doc, style).status).toBe('pending');
  expectBlocked(doc, { ...style, audioMix, skipLockedTransitions: true }, ['音乐']);
  const disabled = { duckingEnabled: false, duckingGainDb: -16 };
  expectBlocked(doc, { ...style, audioMix: disabled }, ['音乐']);
  doc.audioMix = disabled;
  expect(propose(doc, { ...style, audioMix: { ...disabled, duckingGainDb: -5 } }).status).toBe(
    'pending',
  );
});

it('提案后新增定稿锁会重新拦截试看、接受与按卡还原', () => {
  const doc = timeline();
  const card = propose(doc, style);
  const next = acceptModificationCard(doc, card);
  const lock = { type: 'lock_clip', clipId: 'a' } as const;
  const locked = executeWorkCommand(doc, lock);
  expect(reconcilePendingCards(locked, [card])[0]?.status).toBe('blocked_by_lock');
  expect(() => previewModificationCard(locked, card)).toThrow(/定稿/);
  expect(() => acceptModificationCard(locked, card)).toThrow(/定稿/);
  expect(() => assertCardRestoreLocks(executeWorkCommand(next, lock), locked, new Set())).toThrow(
    /定稿/,
  );
});

it('仅修改 surface 主题表面色也会被定稿锁拦截，且转场调色板与保留种类模式与锁检查严格一致', () => {
  const doc = timeline();
  getClip(doc, 'a').locks.locked = true;
  expectBlocked(doc, { ...style, visualTheme: { ...doc.visualTheme, surface: '#172337' } }, ['a']);

  const unlocked = timeline();
  const palette = [
    { type: 'zoom_through', durationTicks: 24_000 },
    { type: 'blur_dissolve', durationTicks: 24_000 },
    { type: 'whip_pan', durationTicks: 18_000 },
  ] as const;
  const varied = executeWorkCommand(unlocked, {
    ...style,
    visualTheme: unlocked.visualTheme,
    transitionPalette: [...palette],
  });
  expect(varied.transitions.map((t) => [t.kind, t.durationTicks])).toEqual([
    ['zoom_through', 24_000],
    ['blur_dissolve', 24_000],
    ['whip_pan', 18_000],
  ]);

  const second = varied.transitions[1];
  expect(second).toBeDefined();
  if (second) {
    second.kind = 'cut';
    second.durationTicks = 0;
  }
  const preserved = executeWorkCommand(varied, {
    ...style,
    visualTheme: varied.visualTheme,
    preferredTransition: { type: 'fade', durationTicks: 15_000 },
    preserveTransitionKinds: true,
  });
  expect(preserved.transitions.map((t) => [t.kind, t.durationTicks])).toEqual([
    ['zoom_through', 15_000],
    ['cut', 0],
    ['whip_pan', 15_000],
  ]);
});
