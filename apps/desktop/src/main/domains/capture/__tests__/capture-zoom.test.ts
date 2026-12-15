import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AutoEditBranches,
  MediaBranches,
  VideoToolSchemas,
  type VideoToolName,
} from '@linetest/contracts';
import { expect, it, onTestFinished } from 'vitest';
import { buildCompactMcpToolResult } from '../../../../acp-bridge/compact-tools.js';
import { JobQueue } from '../../../infra/job-queue.js';
import { coreDomain, unavailableFrames } from '../../../infra/ports.js';
import { sha256 } from '../../../infra/media/scene-files.js';
import { SessionLog } from '../../work/storage/session-log.js';
import { videoTool } from '../../../agent/video-tools/video-tools.js';
import { WorkEditor } from '../../work/editor/work-editor.js';
import { WorkRepository } from '../../work/storage/work-repository.js';

const take = (extra = {}) => ({
  id: 'recording',
  label: '录屏',
  payload: { kind: 'media', assetId: 'v', ...extra },
});
const add = (extra = {}, effects: object[] = []) => ({
  type: 'add_clip',
  trackId: 'main',
  clip: {
    id: 'demo',
    title: '操作演示',
    range: { startTick: 60000, endTick: 300000 },
    activeTakeId: 'recording',
    takes: [take(extra)],
    effects,
  },
});
const click = (tick: number, x = 0.5) => ({ tick, x, y: 0.5 });

function setup(clicks = [click(30000), click(36000, 0.6), click(150000)]) {
  const directory = mkdtempSync(join(tmpdir(), 'lt-capture-zoom-'));
  const video = Buffer.from('合成录屏');
  const initial = coreDomain.create('录屏推近', '16:9');
  initial.assets.push({
    kind: 'video',
    id: 'v',
    durationTicks: 240000,
    location: { kind: 'archived', path: 'assets/captures/window.mp4' },
    sha256: sha256(video),
    licenseStatus: 'owned',
  });
  const repo = WorkRepository.create(directory, initial);
  const queue = new JobQueue();
  onTestFinished(() => {
    queue.close();
    repo.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const editor = new WorkEditor(repo, new SessionLog(repo.index, () => {}), coreDomain, () => {});
  mkdirSync(join(directory, 'assets/captures'), { recursive: true });
  writeFileSync(join(directory, 'assets/captures/window.mp4'), video);
  writeFileSync(join(directory, 'assets/captures/window.events.json'), JSON.stringify({ clicks }));
  const call = (name: VideoToolName, input: unknown) =>
    videoTool({
      editor,
      queue,
      frames: unavailableFrames,
      name,
      input,
      request: new AbortController().signal,
      services: {
        fetchPluginMedia: async () => ({ kind: 'video', filename: 'copy.mp4', bytes: video }),
      },
    });
  const edit = async (...commands: unknown[]) =>
    VideoToolSchemas.propose_timeline_edit.output.parse(
      await call('propose_timeline_edit', { summary: '演示', commands }),
    );
  const place = async (options: object) =>
    MediaBranches.plugin.output.parse(
      await call('add_media', {
        source: 'plugin',
        pluginId: 'local',
        itemId: 'copy',
        ...options,
      }),
    );
  return { editor, call, edit, place, clips: () => repo.work.tracks[0]?.clips ?? [] };
}

it('入轨先制卡，连击合并后回执与试看一致，接受后裁切、拆分和移动保留局部时间', async () => {
  const f = setup();
  const result = await f.edit(add());
  expect(buildCompactMcpToolResult(result).structuredContent).toMatchObject({ autoZoomClicks: 2 });
  expect(f.clips()).toEqual([]);
  const { card } = result;
  const preview = f.editor.previewCard(card.cardId).work.tracks[0]?.clips[0];
  expect(preview?.effects).toMatchObject([
    {
      kind: 'zoom',
      scale: 1.35,
      region: { x: 0.5, y: 0.45 },
      range: { startTick: 30000, endTick: 114000 },
    },
    { kind: 'zoom', range: { startTick: 150000, endTick: 234000 } },
  ]);
  f.editor.review(card.cardId, 'accept');
  const edited = await f.edit(
    { type: 'trim_clip', clipId: 'demo', range: { startTick: 75000, endTick: 270000 } },
    { type: 'split_clip', clipId: 'demo', newClipId: 'right', atTick: 180000 },
    { type: 'move_clip', clipId: 'right', trackId: 'main', startTick: 360000 },
  );
  f.editor.review(edited.card.cardId, 'accept');
  expect(f.clips().map((c) => c.effects.map((e) => e.range))).toEqual([
    [{ startTick: 15000, endTick: 99000 }],
    [{ startTick: 30000, endTick: 90000 }],
  ]);
});

it('先筛选半开取段再合并点击，按取段入点归零', async () => {
  const f = setup([click(59999), click(60000), click(160000), click(180000, 0.6)]);
  const { card } = await f.edit(add({ sourceRange: { startTick: 60000, endTick: 180000 } }));
  expect(card.commands[0]).toMatchObject({
    clip: {
      effects: [
        { range: { startTick: 0, endTick: 84000 } },
        { region: { x: 0.45 }, range: { startTick: 100000, endTick: 184000 } },
      ],
    },
  });
});

it('无点击、关闭、非当前候选、导演自带或同卡另加推近均不自动补', async () => {
  const f = setup();
  const zoom = {
    kind: 'zoom',
    id: 'my-zoom',
    scale: 2,
    range: { startTick: 0, endTick: 50000 },
    region: { x: 0, y: 0, width: 1, height: 1 },
  };
  const off = await f.edit(add({ autoZoom: false }));
  expect(off).toMatchObject({ autoZoomClicks: 0, card: { commands: [{ clip: { effects: [] } }] } });
  expect(JSON.stringify(off.card)).not.toContain('autoZoom');
  expect(await f.edit(add({}, [zoom]))).toMatchObject({
    autoZoomClicks: 0,
    card: { commands: [{ clip: { effects: [zoom] } }] },
  });
  expect(await f.edit(add(), { type: 'add_effect', clipId: 'demo', effect: zoom })).toMatchObject({
    autoZoomClicks: 0,
  });
  const inactive = add();
  inactive.clip.takes.push({
    ...take({ sourceRange: { startTick: 0, endTick: 10000 } }),
    id: 'other',
  });
  expect(
    await f.edit(inactive, { type: 'switch_take', clipId: 'demo', takeId: 'other' }),
  ).toMatchObject({ autoZoomClicks: 0 });
  inactive.clip.activeTakeId = 'other';
  expect(await f.edit(inactive)).toMatchObject({ autoZoomClicks: 0 });
  expect(await setup([]).edit(add())).toMatchObject({ autoZoomClicks: 0 });
});

it('插件入轨复用同指纹录屏，替换和新增候选只提示跳过，定稿锁仍然拦截', async () => {
  const f = setup();
  const placement = { trackId: 'main', startTick: 15000 };
  expect(await f.place({ ...placement, autoZoom: false })).toMatchObject({ autoZoomClicks: 0 });
  const first = await f.place(placement);
  expect(first).toMatchObject({ deduplicated: true, autoZoomClicks: 2 });
  if (!first.card) throw Error('未生成入轨卡');
  f.editor.review(first.card.cardId, 'accept');
  const [clip] = f.clips();
  if (!clip) throw Error('未入轨');
  const clipId = clip.id;
  const replace = await f.place({ clipId });
  const command = { type: 'add_take', clipId, take: take() };
  const skipped = { autoZoomClicks: 0, autoZoomSkipped: 'existing_clip' };
  expect(replace).toMatchObject(skipped);
  if (!replace.card) throw Error('未生成替换卡');
  f.editor.review(replace.card.cardId, 'accept');
  expect(f.clips()[0]?.effects).toEqual(clip.effects);
  const candidate = await f.edit(command);
  expect(candidate).toMatchObject(skipped);
  f.editor.command({ type: 'lock_clip', clipId });
  expect(() => f.editor.review(candidate.card.cardId, 'accept')).toThrow('定稿锁');
  await expect(f.place({ clipId })).rejects.toThrow('定稿');
});

it('分镜按镜头独立取段与关闭推近，开关不进入作品', async () => {
  const f = setup();
  const result = AutoEditBranches.storyboard_draft.output.parse(
    await f.call('propose_auto_edit', {
      kind: 'storyboard_draft',
      packId: 'tech_explainer_scifi',
      summary: '操作示范',
      includeBgm: false,
      scenes: [true, false].map((autoZoom) => ({
        title: '镜头',
        durationSec: 1.5,
        visual: {
          kind: 'media',
          assetId: 'v',
          autoZoom,
          sourceRange: { startTick: 120000, endTick: 210000 },
        },
      })),
    }),
  );
  expect(result).toMatchObject({ autoZoomClicks: 1 });
  f.editor.review(result.card.cardId, 'accept');
  expect(f.clips().map((c) => c.effects)).toMatchObject([
    [{ range: { startTick: 30000, endTick: 90000 } }],
    [],
  ]);
  expect(JSON.stringify(f.clips())).not.toContain('autoZoom');
});

it('倒放变速从取段末样本开始计时，隐式裁切沿用原来的播放窗口', async () => {
  const f = setup([click(39999), click(180000)]);
  const sourceRange = { startTick: 0, endTick: 200000 };
  const reverse = await f.edit(
    add({ sourceRange, playback: { mode: 'play', speed: 2, reverse: true, loop: false } }),
  );
  expect(reverse.card.commands[0]).toMatchObject({
    clip: { effects: [{ range: { startTick: 10000, endTick: 94000 } }] },
  });
  const cropped = await f.edit(
    add({
      sourceRange: { startTick: 60000, endTick: 300000 },
      implicitPlaybackOrigin: { durationTicks: 300000, offsetTicks: 60000 },
    }),
  );
  expect(cropped.card.commands[0]).toMatchObject({
    clip: { effects: [{ range: { startTick: 120000, endTick: 204000 } }] },
  });
});

it('旁车缺失仍可入轨，损坏时隐藏文件内容和路径，关闭推近可以继续制卡', async () => {
  const f = setup();
  const path = join(f.editor.repo.directory, 'assets/captures/window.events.json');
  rmSync(path);
  expect(await f.edit(add())).toMatchObject({ autoZoomClicks: 0 });
  writeFileSync(path, '无效内容');
  await expect(f.edit(add())).rejects.toThrow(
    /^无法读取录屏点击记录，请检查记录或关闭自动推近后重试$/,
  );
  expect(await f.edit(add({ autoZoom: false }))).toMatchObject({ autoZoomClicks: 0 });
});
