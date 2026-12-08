import { expect, it } from 'vitest';
import {
  buildSilentPacingCommands,
  computeSilentReadingDurationTicks,
  executeWorkCommand,
  frameToTickRange,
  planPortraitReflow,
  tickToFrameFloor,
} from '../src/index.js';
import { asset, clip, getClip, narration, primitive, track, transform, work } from './fixtures.js';

it('静音阅读按中英混合计数、标点停顿和默认 220 字/分钟计算，并向上吸附帧', () => {
  const fps = { numerator: 24000, denominator: 1001 };
  const line = '你好世界，read the next example。';
  const estimate = Math.ceil(((8 * 60) / 220 + 0.15 + 0.3) * 60000);
  const ticks = computeSilentReadingDurationTicks(line, undefined, fps);
  expect(ticks).toBe(computeSilentReadingDurationTicks(line, 220, fps));
  expect(ticks).toBeGreaterThanOrEqual(estimate);
  const frame = tickToFrameFloor(ticks, fps);
  expect(frameToTickRange(frame, fps).startTick).toBe(ticks);
  expect(frameToTickRange(frame - 1, fps).startTick).toBeLessThan(estimate);
  expect(computeSilentReadingDurationTicks('短')).toBe(90000);
  expect(computeSilentReadingDurationTicks('字'.repeat(1000))).toBe(720000);
  expect(computeSilentReadingDurationTicks(line, 110, fps)).toBeGreaterThan(ticks);
});

it('静音排时命令可正常执行，保留词锚和节点，不动定稿或包含配音候选的片段', () => {
  const silent = clip('silent', 317, { ...narration, secondaryText: 'Read this sentence first.' });
  silent.cues.push({ id: 'cue', label: '后置节点', atTick: 100000 });
  const locked = clip('locked', 300000);
  locked.locks.locked = true;
  const voiced = clip('voiced', 600000, { ...narration, assetId: asset.id });
  const backup = clip('backup', 900000);
  backup.takes.push({ id: 'b', label: '备选配音', payload: { ...narration, assetId: asset.id } });
  const tooClose = clip('too-close', 1200000);
  const last = clip('last', 1210000);
  const doc = {
    ...work(),
    tracks: [track('v', 'voice', silent, locked, voiced, backup, tooClose, last)],
    assets: [asset],
  };
  doc.silentReadingCpm = 180;
  const commands = buildSilentPacingCommands(doc);
  expect(commands.map((command) => 'clipId' in command && command.clipId)).toEqual([
    'silent',
    'last',
  ]);
  expect(buildSilentPacingCommands(doc, 400)).not.toEqual(commands);
  const updated = commands.reduce((state, command) => executeWorkCommand(state, command), doc);
  const paced = getClip(updated, 'silent');
  expect(paced.range.startTick).toBe(317);
  expect(paced.range.endTick).toBeGreaterThan(100317);
  expect(paced.cues).toEqual(silent.cues);
  expect(paced.takes).toEqual(silent.takes);
  for (const unchanged of [locked, voiced, backup, tooClose]) {
    expect(getClip(updated, unchanged.id)).toEqual(unchanged);
  }
  expect(buildSilentPacingCommands(updated)).toEqual([]);
});

it('竖屏计划通过正式命令写入覆盖，保留横屏摆放，标记越界、缩小及锁定', () => {
  const video = clip('video', 0, { kind: 'media', assetId: asset.id, stream: 'visual' });
  video.transform = { ...transform, opacity: 0.8 };
  const overlay = clip('overlay', 0, primitive);
  overlay.transform = { ...transform, x: 0.75, width: 0.8, height: 1.1, rotationDegrees: 22 };
  const locked = clip('locked', 100, primitive);
  locked.locks.locked = true;
  const doc = {
    ...work(),
    tracks: [track('m', 'main', video, locked), track('o', 'overlay', overlay)],
    assets: [asset],
  };
  const { commands, warnings } = planPortraitReflow(doc);
  const result = commands.reduce((state, command) => executeWorkCommand(state, command), doc);
  expect(getClip(result, 'video').aspectOverrides['9:16']).toMatchObject({
    fit: 'blur_background',
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    opacity: 0.8,
  });
  expect(getClip(result, 'overlay').aspectOverrides['9:16']).toMatchObject({
    rotationDegrees: 22,
  });
  expect(getClip(result, 'overlay').aspectOverrides['9:16']?.width).toBeLessThan(0.8);
  expect(getClip(result, 'video').transform).toEqual(video.transform);
  expect(getClip(result, 'overlay').transform).toEqual(overlay.transform);
  expect(getClip(result, 'locked')).toEqual(locked);
  expect(getClip(doc, 'video').aspectOverrides).toEqual({});
  expect(warnings.map(({ clipId, reason }) => [clipId, reason])).toEqual([
    ['video', 'small_text'],
    ['locked', 'manual_check'],
    ['overlay', 'overflow'],
    ['overlay', 'small_text'],
  ]);
  const cover = planPortraitReflow(doc, { clipIds: ['video'], defaultFit: 'cover' });
  expect(cover.commands).toMatchObject([
    { type: 'set_transform', clipId: 'video', transform: { fit: 'cover' } },
  ]);
  expect(cover.warnings).toMatchObject([{ clipId: 'video', reason: 'cropped_media' }]);
  const portrait = planPortraitReflow(doc, {
    clipIds: ['video'],
    mediaSizes: new Map([[asset.id, { widthPx: 1080, heightPx: 1920 }]]),
  });
  expect(portrait.commands).toMatchObject([{ transform: { fit: 'contain' } }]);
  expect(portrait.warnings).toEqual([]);
});

it('旁白改词时保留双语副行和高亮配置', () => {
  const source = clip('voice', 0, {
    ...narration,
    secondaryText: 'Translation',
    highlights: ['甲'],
  });
  const doc = work(track('v', 'voice', source));
  const result = executeWorkCommand(doc, {
    type: 'edit_take',
    clipId: 'voice',
    takeId: 'a',
    text: '甲继续',
  });
  expect(getClip(result, 'voice').takes[0]?.payload).toMatchObject({
    text: '甲继续',
    secondaryText: 'Translation',
    highlights: ['甲'],
  });
});
