import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CONTAINER_TEMPLATE_IDS,
  NormalizedRectSchema,
  VideoToolSchemas,
} from '@linetest/contracts';
import {
  composeFrame,
  computeSubtitleOccupiedBounds,
  containerLayout,
  prepareWorkScenes,
} from '@linetest/scene-runtime';
import { expect, it, onTestFinished } from 'vitest';
import { transpileCustomSceneSource } from '../../../infra/media/custom-scene-compiler.js';
import { buildSceneTemplate } from '../stage/scene-templates.js';
import { containerFixture } from '../../../__tests__/fixtures/container-fixtures.js';
import { voiceClip } from '../../../__tests__/fixtures/media-fixtures.js';

function setup(count = 1) {
  const directory = mkdtempSync(join(tmpdir(), 'lt-container-'));
  const f = containerFixture(
    directory,
    [Buffer.from('主画面'), Buffer.from('第二画面')].slice(0, count),
  );
  onTestFinished(() => {
    f.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return f;
}

it('write_scene 校验容器参数，源码和模板只能选一个', () => {
  const parse = (templateId: string, props: object = {}) =>
    VideoToolSchemas.write_scene.input.safeParse({
      templateId,
      props,
      track: 'overlay',
      atSec: 0,
      durationSec: 1,
    }).success;
  for (const id of CONTAINER_TEMPLATE_IDS) expect(parse(id)).toBe(true);
  expect(parse('overlay_phone_mockup', { rounded: false, notch: false })).toBe(true);
  expect(parse('overlay_phone_mockup', { rounded: 1 })).toBe(false);
  expect(parse('overlay_laptop_mockup', { extra: true })).toBe(false);
  expect(
    parse('overlay_split_screen', { direction: 'vertical', divider: false, firstLabel: '前' }),
  ).toBe(true);
  expect(parse('overlay_split_screen', { direction: 'left' })).toBe(false);
  expect(parse('overlay_split_screen', { secondLabel: '长'.repeat(17) })).toBe(false);
  expect(parse('overlay_picture_in_picture', { placement: 'middle' })).toBe(false);
  expect(
    VideoToolSchemas.write_scene.input.safeParse({
      templateId: 'overlay_phone_mockup',
      code: 'export function renderFrame() {}',
    }).success,
  ).toBe(false);
});

it.each(CONTAINER_TEMPLATE_IDS)('%s 的双画幅定位、测量框与合成器采用同一洞口', async (id) => {
  const { defaultProps } = buildSceneTemplate(id);
  const geometry = containerLayout(id, defaultProps);
  const { repo, editor, propose, positionMedia } = setup(geometry['16:9'].length);
  positionMedia(geometry);
  const { card, stagingPath, trackId, clipId, startSec, endSec } = await propose(id);
  expect([startSec, endSec]).toEqual([0, 1]);
  expect(card.commands.map((c) => c.type)).toEqual(
    geometry['16:9'].length === 1 ? ['add_clip'] : ['add_track', 'add_clip'],
  );
  const { work, stagedSources } = editor.previewCard(card.cardId);
  const added = card.commands.find((c) => c.type === 'add_clip');
  expect(added).toMatchObject({
    trackId,
    clip: { id: clipId, range: { startTick: 0, endTick: 60000 } },
  });
  expect(work.tracks.find((t) => t.id === trackId)?.kind).toBe('overlay');
  const source = stagedSources.get(stagingPath);
  if (!source) throw Error('缺少暂存源码');
  const customScenes = {
    [stagingPath]: transpileCustomSceneSource(source, stagingPath, 'canvas2d'),
  };
  const prepared = await prepareWorkScenes(work, editor.domain.resolve(work));
  for (const aspectRatio of ['16:9', '9:16'] as const) {
    const widthPx = aspectRatio === '16:9' ? 1920 : 1080;
    const heightPx = aspectRatio === '16:9' ? 1080 : 1920;
    const { frame, issues } = composeFrame({
      prepared,
      frameIndex: 0,
      viewport: { aspectRatio, widthPx, heightPx },
      customScenes,
    });
    // 竖屏笔记本按整幅居中，屏幕右缘进入平台预留区时仍应如实提示。
    if (id === 'overlay_laptop_mockup' && aspectRatio === '9:16') {
      expect(issues).toEqual([
        expect.objectContaining({ kind: 'outside_safe_area', elementIds: [id + '-screen-0'] }),
      ]);
    } else expect(issues).toEqual([]);
    const screens = frame.layers.at(-1)?.elements.filter((e) => e.id.startsWith(id + '-screen'));
    const rects = geometry[aspectRatio];
    const pip = id === 'overlay_picture_in_picture';
    expect(screens).toHaveLength(pip ? 1 : rects.length);
    rects.forEach((rect, i) => {
      expect(NormalizedRectSchema.safeParse(rect).success).toBe(true);
      const box = frame.layers[i]?.box;
      if (pip && !i) return;
      expect(screens?.[pip ? 0 : i]?.box).toEqual(box);
      if (!box) throw Error('无洞口');
      if (id === 'overlay_phone_mockup') expect(box.width / box.height).toBeCloseTo(9 / 16);
      if (id === 'overlay_laptop_mockup') expect(box.width / box.height).toBeCloseTo(16 / 9);
    });
  }
  editor.review(card.cardId, 'accept');
  expect(repo.work.tracks[0]?.clips[0]?.aspectOverrides['9:16']).toMatchObject(
    geometry['9:16'][0] ?? {},
  );
});

it('独立叠加不改变定稿素材，原位替换仍受画面定稿锁保护', async () => {
  const { repo, editor, propose } = setup(1);
  editor.command({ type: 'lock_clip', clipId: 'shot0' });
  const original = repo.work.tracks[0]?.clips[0];
  const { card, clipId } = await propose('overlay_phone_mockup');
  editor.review(card.cardId, 'accept');
  expect(repo.work.tracks[0]?.clips[0]).toEqual(original);
  const next = await propose('overlay_laptop_mockup', { clipId });
  editor.command({ type: 'lock_clip', clipId });
  expect(() => editor.review(next.card.cardId, 'accept')).toThrow();
  const staged = () => readdirSync(join(repo.directory, 'scenes/.staging'));
  const before = staged();
  await expect(propose('overlay_split_screen', { clipId })).rejects.toThrow('已定稿');
  expect(staged()).toEqual(before);
});

it('缺失叠加轨时同卡补轨并按秒定位，不依赖底轨素材', async () => {
  const { editor, propose } = setup(0);
  editor.command({ type: 'remove_track', trackId: 'overlay' });
  const { card, trackId, startSec, endSec } = await propose('overlay_laptop_mockup', {
    atSec: 0.5,
    durationSec: 1.25,
  });
  expect([startSec, endSec]).toEqual([0.5, 1.75]);
  expect(card.commands.map((c) => c.type)).toEqual(['add_track', 'add_clip']);
  const track = editor.previewCard(card.cardId).work.tracks.find((t) => t.id === trackId);
  expect(track?.kind).toBe('overlay');
  expect(track?.clips[0]?.range).toEqual({ startTick: 30000, endTick: 105000 });
});

it('与双行字幕重叠时由原有排版检查点名具体洞口', async () => {
  const { editor, propose } = setup();
  editor.command([
    { type: 'add_clip', trackId: 'voice', clip: voiceClip('words', '第一行字幕\n第二行字幕', 0) },
  ]);
  const { card, stagingPath } = await propose('overlay_split_screen');
  const { work, stagedSources } = editor.previewCard(card.cardId);
  const prepared = await prepareWorkScenes(work, editor.domain.resolve(work));
  const { issues } = composeFrame({
    prepared,
    frameIndex: 5,
    viewport: { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 },
    customScenes: {
      [stagingPath]: transpileCustomSceneSource(
        stagedSources.get(stagingPath) ?? '',
        stagingPath,
        'canvas2d',
      ),
    },
  });
  expect(
    issues.some(
      (issue) =>
        issue.kind === 'overlap' &&
        issue.elementIds.some((id) => id.startsWith('overlay_split_screen-screen')),
    ),
  ).toBe(true);
});

it.each(['top_left', 'top_right', 'bottom_left', 'bottom_right'])(
  '画中画 %s 两种画幅均保留全幅主画面，小窗在指定角且严格避开底部双行字幕',
  (placement) => {
    const layout = containerLayout('overlay_picture_in_picture', { placement });
    for (const ratio of ['16:9', '9:16'] as const) {
      const [base, box] = layout[ratio];
      const width = ratio === '16:9' ? 1920 : 1080;
      const height = ratio === '16:9' ? 1080 : 1920;
      expect(base).toEqual({ x: 0, y: 0, width: 1, height: 1 });
      if (!box) throw Error('缺少小窗');
      const subTop = computeSubtitleOccupiedBounds({
        aspectRatio: ratio,
        widthPx: width,
        heightPx: height,
      }).topPx;
      expect((box.y + box.height) * height).toBeLessThanOrEqual(subTop);
      expect(box.x + box.width / 2 < 0.5).toBe(placement.endsWith('left'));
      expect(box.y + box.height / 2 < 0.5).toBe(placement.startsWith('top'));
    }
  },
);

it('画中画支持 circle 圆形与 portrait_card 竖卡形态，分屏支持 splitRatio 非对称比例', () => {
  const circle = containerLayout('overlay_picture_in_picture', {
    placement: 'bottom_right',
    shape: 'circle',
  });
  for (const ratio of ['16:9', '9:16'] as const) {
    const [, box] = circle[ratio];
    const width = ratio === '16:9' ? 1920 : 1080;
    const height = ratio === '16:9' ? 1080 : 1920;
    expect(box).toBeDefined();
    if (box) expect(box.width * width).toBeCloseTo(box.height * height);
  }
  const portraitCard = containerLayout('overlay_picture_in_picture', {
    placement: 'bottom_right',
    shape: 'portrait_card',
  });
  const [, card169] = portraitCard['16:9'];
  expect(card169).toBeDefined();
  if (card169) expect((card169.width * 1920) / (card169.height * 1080)).toBeCloseTo(9 / 16, 1);

  const split = containerLayout('overlay_split_screen', {
    direction: 'horizontal',
    splitRatio: 0.62,
  });
  const [left, right] = split['16:9'];
  expect(left && right).toBeTruthy();
  if (left && right) expect(left.width / (left.width + right.width)).toBeCloseTo(0.62, 2);
});

it('保留素材原有的横竖屏裁切，接受后可原位改成另一种容器', async () => {
  const { editor, propose } = setup(1);
  const crop = { x: 0.1, y: 0.1, width: 0.6, height: 0.7 };
  const portrait = { ...crop, width: 0.3 };
  const transform = {
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    fit: 'contain',
    opacity: 1,
    rotationDegrees: 0,
    blendMode: 'normal',
    crop,
  } as const;
  editor.command([
    { type: 'set_transform', aspectRatio: '16:9', clipId: 'shot0', transform },
    {
      type: 'set_transform',
      aspectRatio: '9:16',
      clipId: 'shot0',
      transform: { ...transform, crop: portrait },
    },
  ]);
  const { card } = await propose('overlay_phone_mockup');
  const first = card.commands[0];
  if (first?.type !== 'add_clip') throw Error('缺少容器');
  editor.review(card.cardId, 'accept');
  const next = await propose('overlay_laptop_mockup', { clipId: first.clip.id });
  const projected = editor.previewCard(next.card.cardId).work;
  expect(projected.tracks[1]?.clips).toHaveLength(1);
  expect(projected.tracks[0]?.clips[0]).toMatchObject({
    transform: { crop },
    aspectOverrides: { '9:16': { crop: portrait } },
  });
});

it.each([undefined, 'horizontal', 'vertical'])(
  '分屏方向 %s 遵循画幅默认值或显式选择，左右留白对称',
  (direction) => {
    const { defaultProps } = buildSceneTemplate(
      'overlay_split_screen',
      direction ? { direction } : {},
    );
    const layout = containerLayout('overlay_split_screen', defaultProps);
    for (const ratio of ['16:9', '9:16'] as const) {
      const [first, second] = layout[ratio];
      if (!first || !second) throw Error('缺少分屏洞口');
      expect(first.x).toBeCloseTo(1 - second.x - second.width);
      const vertical = direction ? direction === 'vertical' : ratio === '9:16';
      expect(first.x === second.x).toBe(vertical);
      expect(first.y === second.y).toBe(!vertical);
    }
  },
);
