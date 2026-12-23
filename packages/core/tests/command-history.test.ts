import { expect, it } from 'vitest';
import { type EffectSpec, type WorkCommand, type TransitionSpec } from '@linetest/contracts';
import { executeWorkCommand, resolveTimeline, WorkHistoryEngine } from '../src/index.js';
import { asset, clip, getClip, narration, primitive, track, transform, work } from './fixtures.js';

it('定稿片段不阻挡改名，执行、撤销和重做始终一起变更标题和来源', () => {
  const doc = work(track('m', 'main', clip('a', 0, primitive)));
  doc.metadata.titleSource = 'prompt';
  const locked = new WorkHistoryEngine(doc).execute({ type: 'lock_clip', clipId: 'a' });
  const renamed = locked.execute(
    { type: 'set_work_title', title: '  晨雾  ', titleSource: 'director' },
    { source: 'agent' },
  );
  expect(renamed.baseWork).toEqual({
    ...locked.baseWork,
    metadata: { ...doc.metadata, title: '晨雾', titleSource: 'director' },
  });
  const undone = renamed.undo();
  expect(undone.baseWork).toEqual(locked.baseWork);
  expect(undone.redo().baseWork).toEqual(renamed.baseWork);
});

it('完整领域命令通过同一公开入口执行，目标和输入保持独立', () => {
  const initial = work(track('m', 'main'), track('o', 'overlay'));
  let doc = initial;
  const edit = (command: WorkCommand) => {
    doc = executeWorkCommand(doc, command);
  };
  const a = clip('a', 0, primitive);
  edit({ type: 'add_clip', trackId: 'm', clip: a });
  edit({ type: 'add_clip', trackId: 'm', clip: clip('b', 100) });
  edit({ type: 'set_aspect_ratio', aspectRatio: '9:16' });
  edit({ type: 'move_clip', clipId: 'a', trackId: 'o', startTick: 10 });
  edit({ type: 'trim_clip', clipId: 'a', range: { startTick: 20, endTick: 100 } });
  expect(doc.tracks.find((t) => t.id === 'o')?.clips[0]?.range).toEqual({
    startTick: 20,
    endTick: 100,
  });
  edit({
    type: 'set_anchor',
    clipId: 'a',
    anchor: { targetClipId: 'b', cueId: 'second', offsetTicks: 0 },
  });
  expect(resolveTimeline(doc).clips.find((c) => c.clipId === 'a')?.range.startTick).toBe(155);
  edit({ type: 'set_anchor', clipId: 'a', anchor: null });
  edit({ type: 'set_transform', clipId: 'a', aspectRatio: '16:9', transform });
  edit({
    type: 'set_transform',
    clipId: 'a',
    aspectRatio: '9:16',
    transform: { ...transform, x: 0.25 },
  });
  expect(getClip(doc, 'a')).toMatchObject({ transform, aspectOverrides: { '9:16': { x: 0.25 } } });
  edit({ type: 'add_take', clipId: 'a', take: { id: 'b', label: '旁白', payload: narration } });
  edit({ type: 'switch_take', clipId: 'a', takeId: 'b' });
  expect(getClip(doc, 'a').activeTakeId).toBe('b');
  edit({ type: 'remove_take', clipId: 'a', takeId: 'b' });
  expect(getClip(doc, 'a').activeTakeId).toBe('a');
  edit({
    type: 'update_primitive',
    clipId: 'a',
    takeId: 'a',
    object: { id: 'eq', kind: 'math_formula', latex: 'y' },
  });
  expect(getClip(doc, 'a').takes[0]?.payload).toMatchObject({ objects: [{ latex: 'y' }] });
  const fx: EffectSpec = {
    id: 'gain',
    kind: 'gain',
    range: { startTick: 0, endTick: 10 },
    gainDb: 0,
  };
  edit({ type: 'add_effect', clipId: 'a', effect: fx });
  edit({ type: 'update_effect', clipId: 'a', effect: { ...fx, gainDb: -4 } });
  expect(getClip(doc, 'a').effects[0]).toMatchObject({ gainDb: -4 });
  edit({ type: 'remove_effect', clipId: 'a', effectId: 'gain' });
  const tr: TransitionSpec = {
    id: 'cut',
    fromClipId: 'a',
    toClipId: 'b',
    durationTicks: 0,
    kind: 'cut',
  };
  edit({ type: 'move_clip', clipId: 'a', trackId: 'm', startTick: 20 });
  edit({ type: 'add_transition', transition: tr });
  edit({ type: 'update_transition', transition: { ...tr, kind: 'fade', durationTicks: 12 } });
  expect(doc.transitions[0]).toMatchObject({ kind: 'fade', durationTicks: 12 });
  edit({ type: 'remove_transition', transitionId: 'cut' });
  edit({
    type: 'add_annotation',
    annotation: { id: 'note', atTick: 23, status: 'open', text: '核对', clipId: 'a' },
  });
  edit({
    type: 'update_annotation',
    annotation: { id: 'note', atTick: 23, status: 'resolved', text: '已复核', clipId: 'a' },
  });
  edit({ type: 'register_asset', asset });
  edit({ type: 'update_asset', asset: { ...asset, licenseStatus: 'owned' } });
  const provenance = {
    id: 'src',
    source: { kind: 'asset', assetId: asset.id },
    licenseStatus: 'owned',
  } as const;
  edit({ type: 'set_provenance', clipId: 'a', provenance });
  edit({ type: 'set_provenance', clipId: 'a', provenance: { ...provenance, licenseNote: '实拍' } });
  expect(getClip(doc, 'a').provenance).toEqual([{ ...provenance, licenseNote: '实拍' }]);
  edit({ type: 'lock_clip', clipId: 'a' });
  expect(() => edit({ type: 'remove_clip', clipId: 'a' })).toThrow(/定稿/);
  edit({ type: 'unlock_clip', clipId: 'a' });
  edit({ type: 'split_clip', clipId: 'a', atTick: 40, newClipId: 'right' });
  edit({ type: 'remove_clip', clipId: 'a' });
  expect(doc).toMatchObject({
    aspectRatio: '9:16',
    transitions: [],
    annotations: [{ status: 'resolved' }],
    assets: [{ licenseStatus: 'owned' }],
  });
  expect(doc.annotations[0]).not.toHaveProperty('clipId');
  expect(initial.tracks.flatMap((t) => t.clips)).toEqual([]);
  expect(a.range.startTick).toBe(0);
});

it('切分迁移右段的词锚点和具名节点，按速率同步媒体源区间；后续修剪以可见时间为准', () => {
  const source = clip('source', 100);
  source.cues.push({ id: 'cut', label: '切点', atTick: 50 });
  const dependent = clip('label');
  dependent.anchor = { targetClipId: 'source', cueId: 'second', offsetTicks: 3 };
  let doc = executeWorkCommand(work(track('m', 'main', source), track('o', 'overlay', dependent)), {
    type: 'register_asset',
    asset,
  });
  doc = executeWorkCommand(doc, {
    type: 'add_take',
    clipId: 'source',
    take: {
      id: 'video',
      label: '媒体',
      payload: {
        kind: 'media',
        assetId: 'asset',
        stream: 'visual',
        sourceRange: { startTick: 1000, endTick: 1200 },
        playback: { mode: 'play', speed: 2, reverse: true, loop: false },
      },
    },
  });
  const split = executeWorkCommand(doc, {
    type: 'split_clip',
    clipId: 'source',
    atTick: 150,
    newClipId: 'right',
  });
  const right = getClip(split, 'right');
  expect(right.cues).toMatchObject([{ id: 'cut', atTick: 0 }]);
  expect(getClip(split, 'source').cues).toEqual([]);
  expect(right.takes[0]?.payload).toMatchObject({
    words: [{ id: 'second', startTick: 5, endTick: 20 }],
  });
  expect(right.takes[1]?.payload).toMatchObject({
    sourceRange: { startTick: 1000, endTick: 1100 },
  });
  expect(getClip(split, 'source').takes[1]?.payload).toMatchObject({
    sourceRange: { startTick: 1100, endTick: 1200 },
  });
  expect(getClip(split, 'label').anchor?.targetClipId).toBe('right');
  const trimmed = executeWorkCommand(split, {
    type: 'trim_clip',
    clipId: 'right',
    range: { startTick: 153, endTick: 175 },
  });
  expect(getClip(trimmed, 'right').takes[0]?.payload).toMatchObject({
    words: [{ id: 'second', startTick: 2, endTick: 17 }],
  });
  expect(resolveTimeline(trimmed).clips.find((c) => c.clipId === 'label')?.range.startTick).toBe(
    158,
  );
  const locked = executeWorkCommand(doc, { type: 'lock_clip', clipId: 'label' });
  expect(() =>
    executeWorkCommand(locked, {
      type: 'split_clip',
      clipId: 'source',
      atTick: 150,
      newClipId: 'right',
    }),
  ).toThrow(/定稿/);
});

it('整段锁拦截转场与批注的旧归属；元素锁拦截原语、特效改绑和删除候选', () => {
  const d = clip('d', 0, primitive);
  d.effects.push({
    id: 'fx',
    kind: 'gain',
    range: { startTick: 0, endTick: 10 },
    gainDb: -2,
    targetElementId: 'eq',
  });
  let doc = work(track('m', 'main', d, clip('b', 100), clip('c', 200)));
  doc = executeWorkCommand(doc, {
    type: 'add_take',
    clipId: 'd',
    take: { id: 'second', label: '候选', payload: narration },
  });
  doc = executeWorkCommand(doc, { type: 'lock_clip', clipId: 'd', elementId: 'eq' });
  const blocked: WorkCommand[] = [
    {
      type: 'update_primitive',
      clipId: 'd',
      takeId: 'a',
      object: { id: 'eq', kind: 'math_formula', latex: 'z' },
    },
    { type: 'remove_effect', clipId: 'd', effectId: 'fx' },
    {
      type: 'update_effect',
      clipId: 'd',
      effect: { id: 'fx', kind: 'gain', range: { startTick: 0, endTick: 10 }, gainDb: -4 },
    },
    { type: 'switch_take', clipId: 'd', takeId: 'second' },
    { type: 'remove_take', clipId: 'd', takeId: 'a' },
    { type: 'remove_clip', clipId: 'd' },
  ];
  for (const cmd of blocked) expect(() => executeWorkCommand(doc, cmd)).toThrow(/定稿/);
  const tr: TransitionSpec = {
    id: 't',
    kind: 'cut',
    fromClipId: 'd',
    toClipId: 'b',
    durationTicks: 0,
  };
  doc = executeWorkCommand(doc, { type: 'add_transition', transition: tr });
  doc = executeWorkCommand(doc, {
    type: 'add_annotation',
    annotation: { id: 'note', clipId: 'b', status: 'open', text: 'x', atTick: 1 },
  });
  doc = executeWorkCommand(doc, { type: 'lock_clip', clipId: 'b' });
  doc = executeWorkCommand(doc, { type: 'lock_clip', clipId: 'b', elementId: 'extra' });
  expect(getClip(doc, 'b').locks).toEqual({ locked: true, elementIds: ['extra'] });
  for (const cmd of [
    { type: 'update_transition', transition: { ...tr, toClipId: 'c' } },
    { type: 'remove_transition', transitionId: 't' },
    {
      type: 'update_annotation',
      annotation: { id: 'note', clipId: 'c', status: 'resolved', text: 'xx', atTick: 1 },
    },
  ] satisfies WorkCommand[])
    expect(() => executeWorkCommand(doc, cmd)).toThrow(/定稿/);
  expect(() =>
    executeWorkCommand(doc, { type: 'unlock_clip', clipId: 'b' }, { source: 'agent' }),
  ).toThrow();
  expect(() =>
    executeWorkCommand(doc, { type: 'update_asset', asset }, { source: 'agent' }),
  ).toThrow();
  doc = executeWorkCommand(doc, { type: 'unlock_clip', clipId: 'd', elementId: 'eq' });
  expect(executeWorkCommand(doc, blocked[0] as WorkCommand)).toBeDefined();
});

it('历史前进、撤销、重做和重置均相互隔离，分支编辑清空重做', () => {
  const doc = work(track('m', 'main', clip('a')));
  const first = new WorkHistoryEngine(doc);
  const second = first.execute({
    type: 'trim_clip',
    clipId: 'a',
    range: { startTick: 20, endTick: 80 },
  });
  getClip(doc, 'a').title = '输入变化';
  getClip(second.baseWork, 'a').title = '输出变化';
  const [snapshot] = second.undoStack;
  if (snapshot) getClip(snapshot, 'a').title = '副本变化';
  expect(first.undoStack).toEqual([]);
  expect(getClip(first.baseWork, 'a').title).toBe('a');
  const back = second.undo();
  expect(back.baseWork).toEqual(first.baseWork);
  expect(back.redo().baseWork).toEqual(second.baseWork);
  expect(back.execute({ type: 'set_aspect_ratio', aspectRatio: '9:16' }).redoStack).toHaveLength(0);
  expect(second.reset(doc).undoStack).toHaveLength(0);
  expect(() => second.execute({ type: 'remove_take', clipId: 'a', takeId: 'a' })).toThrow();
  expect(() =>
    second.execute({ type: 'split_clip', clipId: 'a', atTick: 80, newClipId: 'b' }),
  ).toThrow();
  expect(second.undoStack).toHaveLength(1);
});

it('分数倍速切点的两个源区间共享同一整数边界', () => {
  const doc = executeWorkCommand(work(track('m', 'main')), { type: 'register_asset', asset });
  const media = clip('video', 0, {
    kind: 'media',
    assetId: asset.id,
    stream: 'visual',
    sourceRange: { startTick: 0, endTick: 50 },
    playback: { mode: 'play', speed: 0.5, reverse: false, loop: false },
  });
  const added = executeWorkCommand(doc, { type: 'add_clip', trackId: 'm', clip: media });
  const split = executeWorkCommand(added, {
    type: 'split_clip',
    clipId: 'video',
    atTick: 25,
    newClipId: 'tail',
  });
  expect(getClip(split, 'video').takes[0]?.payload).toMatchObject({
    sourceRange: { startTick: 0, endTick: 13 },
  });
  expect(getClip(split, 'tail').takes[0]?.payload).toMatchObject({
    sourceRange: { startTick: 13, endTick: 50 },
  });
});

it.each(['video', 'audio', 'image', 'font'] as const)(
  '缺省源区间的 %s 切分与裁头按素材类型保留源相位',
  (kind) => {
    const registered = executeWorkCommand(work(track('m', 'main')), {
      type: 'register_asset',
      asset: { ...asset, kind },
    });
    const take = clip('source', 10, {
      kind: 'media',
      assetId: asset.id,
      stream: kind === 'audio' ? 'audio' : 'visual',
    });
    const doc = executeWorkCommand(registered, { type: 'add_clip', trackId: 'm', clip: take });
    const split = executeWorkCommand(doc, {
      type: 'split_clip',
      clipId: 'source',
      atTick: 39,
      newClipId: 'right',
    });
    const trimmed = executeWorkCommand(doc, {
      type: 'trim_clip',
      clipId: 'source',
      range: { startTick: 39, endTick: 110 },
    });
    for (const payload of [
      getClip(split, 'right').takes[0]?.payload,
      getClip(trimmed, 'source').takes[0]?.payload,
    ]) {
      if (kind === 'image' || kind === 'font') expect(payload).not.toHaveProperty('sourceRange');
      else expect(payload).toMatchObject({ sourceRange: { startTick: 29, endTick: 100 } });
    }
  },
);

it.each([false, true])('缺省源区间半速切分及再次裁头，保留初次播放原点（倒放 %s）', (reverse) => {
  const registered = executeWorkCommand(work(track('m', 'main')), {
    type: 'register_asset',
    asset,
  });
  const doc = executeWorkCommand(registered, {
    type: 'add_clip',
    trackId: 'm',
    clip: clip('v', 10, {
      kind: 'media',
      assetId: asset.id,
      stream: 'visual',
      playback: { mode: 'play', speed: 0.5, reverse, loop: false },
    }),
  });
  const split = executeWorkCommand(doc, {
    type: 'split_clip',
    clipId: 'v',
    atTick: 39,
    newClipId: 'right',
  });
  expect(getClip(split, 'right').takes[0]?.payload).toMatchObject({
    sourceRange: reverse ? { startTick: 0, endTick: 35 } : { startTick: 15, endTick: 50 },
    implicitPlaybackOrigin: { durationTicks: 100, offsetTicks: 29 },
  });
  expect(getClip(split, 'v').takes[0]?.payload).toMatchObject({
    sourceRange: reverse ? { startTick: 35, endTick: 50 } : { startTick: 0, endTick: 15 },
    implicitPlaybackOrigin: { durationTicks: 100, offsetTicks: 0 },
  });
  const trimmed = executeWorkCommand(split, {
    type: 'trim_clip',
    clipId: 'right',
    range: { startTick: 45, endTick: 46 },
  });
  expect(getClip(trimmed, 'right').takes[0]?.payload).toMatchObject({
    sourceRange: reverse ? { startTick: 32, endTick: 33 } : { startTick: 17, endTick: 18 },
    implicitPlaybackOrigin: { durationTicks: 100, offsetTicks: 35 },
  });
});

it.each([undefined, { startTick: 200, endTick: 300 }])(
  '配音旁白切分后再裁切，取段及词锚随各自入点更新（%j）',
  (sourceRange) => {
    const doc = work(track('voice', 'voice', clip('v', 100)));
    doc.assets.push({ ...asset, kind: 'audio', durationTicks: 300 });
    const take = getClip(doc, 'v').takes[0];
    if (!take) throw Error('缺少旁白');
    take.payload = { ...narration, assetId: asset.id, ...(sourceRange && { sourceRange }) };
    const origin = sourceRange?.startTick ?? 0;
    const split = executeWorkCommand(doc, {
      type: 'split_clip',
      clipId: 'v',
      atTick: 140,
      newClipId: 'right',
    });
    const left = getClip(split, 'v').takes[0]?.payload;
    expect(left).toMatchObject({ words: [narration.words[0]] });
    if (sourceRange)
      expect(left).toMatchObject({ sourceRange: { startTick: origin, endTick: origin + 40 } });
    else expect(left).not.toHaveProperty('sourceRange');
    expect(getClip(split, 'right').takes[0]?.payload).toMatchObject({
      sourceRange: { startTick: origin + 40, endTick: origin + 100 },
      words: [{ id: 'second', startTick: 15, endTick: 30 }],
    });
    const trimmed = executeWorkCommand(split, {
      type: 'trim_clip',
      clipId: 'right',
      range: { startTick: 160, endTick: 185 },
    });
    expect(getClip(trimmed, 'right').takes[0]?.payload).toMatchObject({
      sourceRange: { startTick: origin + 60, endTick: origin + 85 },
      words: [{ id: 'second', startTick: 0, endTick: 10 }],
    });
  },
);

it('整段裁过录音出点时保留源内最后一刻度', () => {
  const doc = work(track('voice', 'voice', clip('v')));
  doc.assets.push({ ...asset, kind: 'audio', durationTicks: 500 });
  const take = getClip(doc, 'v').takes[0];
  if (!take) throw Error('缺少旁白');
  take.payload = { ...narration, assetId: asset.id, sourceRange: { startTick: 200, endTick: 210 } };
  const trimmed = executeWorkCommand(doc, {
    type: 'trim_clip',
    clipId: 'v',
    range: { startTick: 80, endTick: 100 },
  });
  expect(getClip(trimmed, 'v').takes[0]?.payload).toMatchObject({
    sourceRange: { startTick: 209, endTick: 210 },
    words: [],
  });
});

it.each([undefined, { startTick: 20, endTick: 120 }])(
  '向左扩展录音须在源内，词与具名节点仍挂在同一录音时刻（%j）',
  (sourceRange) => {
    const voice = clip('v', 100);
    voice.cues.push({ id: 'cue', label: '重音', atTick: 20 });
    const label = clip('label');
    label.anchor = { targetClipId: 'v', cueId: 'first', offsetTicks: 0 };
    const doc = work(track('voice', 'voice', voice), track('overlay', 'overlay', label));
    doc.assets.push({ ...asset, kind: 'audio', durationTicks: 120 });
    const take = getClip(doc, 'v').takes[0];
    if (!take) throw Error('缺少旁白');
    take.payload = { ...narration, assetId: asset.id, ...(sourceRange && { sourceRange }) };
    const before = structuredClone(doc);
    const trim = (startTick: number) =>
      executeWorkCommand(doc, {
        type: 'trim_clip',
        clipId: 'v',
        range: { startTick, endTick: 200 },
      });
    const earliest = 100 - (sourceRange?.startTick ?? 0);
    expect(() => trim(earliest - 1)).toThrow('无法向左超出原录音起点');
    expect(doc).toEqual(before);
    if (!sourceRange) return;
    const extended = trim(earliest);
    expect(getClip(extended, 'v')).toMatchObject({
      cues: [{ id: 'cue', atTick: 40 }],
      takes: [
        {
          payload: {
            sourceRange: { startTick: 0, endTick: 120 },
            words: [
              { startTick: 30, endTick: 50 },
              { startTick: 75, endTick: 90 },
            ],
          },
        },
      ],
    });
    expect(resolveTimeline(extended).clips.find((c) => c.clipId === 'label')?.range.startTick).toBe(
      110,
    );
  },
);

it.each([undefined, { startTick: 20, endTick: 100 }])(
  '旁白收短尾部后重新拉长，可恢复到原录音末尾（%j）',
  (sourceRange) => {
    const doc = work(track('voice', 'voice', clip('v', 100)));
    doc.assets.push({ ...asset, kind: 'audio', durationTicks: sourceRange ? 100 : 60 });
    const take = getClip(doc, 'v').takes[0];
    if (!take) throw Error('缺少旁白');
    take.payload = { ...narration, assetId: asset.id, ...(sourceRange && { sourceRange }) };
    const trim = (current: typeof doc, endTick: number) =>
      executeWorkCommand(current, {
        type: 'trim_clip',
        clipId: 'v',
        range: { startTick: 100, endTick },
      });
    const short = trim(doc, 140);
    const restored = trim(short, 220);
    if (sourceRange) {
      expect(getClip(short, 'v').takes[0]?.payload).toMatchObject({
        sourceRange: { startTick: 20, endTick: 60 },
      });
      expect(getClip(restored, 'v').takes[0]?.payload).toMatchObject({ sourceRange });
    } else {
      // 只收短录音后的空白也应保留缺省取段。
      expect(getClip(trim(doc, 170), 'v').takes[0]?.payload).not.toHaveProperty('sourceRange');
      expect(getClip(short, 'v').takes[0]?.payload).not.toHaveProperty('sourceRange');
      expect(getClip(restored, 'v').takes[0]?.payload).not.toHaveProperty('sourceRange');
    }
  },
);

it('时间段批注拆分和平移后保留时长，剪短片尾时截短或退为单点', () => {
  const doc = work(track('main', 'main', clip('a')));
  const note = {
    id: 'note',
    atTick: 50,
    durationTicks: 40,
    text: '放慢',
    status: 'open' as const,
    clipId: 'a',
  };
  const marked = executeWorkCommand(doc, { type: 'add_annotation', annotation: note });
  const split = executeWorkCommand(marked, {
    type: 'split_clip',
    clipId: 'a',
    newClipId: 'right',
    atTick: 40,
  });
  const right = { ...note, clipId: 'right' };
  expect(split.annotations).toEqual([right]);
  const moved = executeWorkCommand(split, {
    type: 'update_annotation',
    annotation: { ...right, atTick: 55 },
  });
  expect(moved.annotations).toEqual([{ ...right, atTick: 55 }]);
  const trimmed = executeWorkCommand(moved, {
    type: 'trim_clip',
    clipId: 'right',
    range: { startTick: 40, endTick: 70 },
  });
  expect(trimmed.annotations).toEqual([{ ...right, atTick: 55, durationTicks: 15 }]);
  const removed = executeWorkCommand(trimmed, { type: 'remove_clip', clipId: 'right' });
  expect(removed.annotations).toEqual([{ id: 'note', atTick: 40, text: '放慢', status: 'open' }]);
  expect(marked.annotations).toEqual([note]);
});
