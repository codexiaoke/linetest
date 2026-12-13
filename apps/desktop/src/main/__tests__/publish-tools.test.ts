import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  ExportBranches,
  PreviewBranches,
  TICKS_PER_SECOND,
  VideoToolSchemas,
  type WorkCut,
} from '@linetest/contracts';
import { frameToTickRange, tickRangeToFrameBounds } from '@linetest/core';
import { expect, it } from 'vitest';
import { planCutExport } from '../cut-export.js';
import type { WorkbenchHostController } from '../workbench-controller.js';
import {
  acceptEdit,
  callDirector,
  currentWork,
  voiceClip,
  withMediaWork,
} from './media-fixtures.js';

const cut: WorkCut = {
  id: 'short',
  title: '回顾',
  segments: [
    { startTick: 30000, endTick: 90000 },
    { startTick: 150000, endTick: 240000 },
  ],
  aspectRatio: '9:16',
};
const setCut = { type: 'set_cut', cut };
const edit = async (host: WorkbenchHostController, command: unknown) =>
  VideoToolSchemas.propose_timeline_edit.output.parse(
    await acceptEdit(host, 'propose_timeline_edit', { summary: '剪辑', commands: [command] }),
  );
const add = { type: 'add_clip', trackId: 'voice', clip: voiceClip('long', '一屏跨越切点', 0) };

it('清单从待审到按卡撤销，保留独立版本，拦截后来改过同一版本的卡', async () => {
  await withMediaWork(async (host) => {
    await edit(host, add);
    const before = currentWork(host);
    const first = VideoToolSchemas.propose_timeline_edit.output.parse(
      await callDirector(host, 'propose_timeline_edit', { summary: '提案', commands: [setCut] }),
    ).card;
    expect(first.summary).toBe('新建精华版「回顾」：2 段，共 0:02');
    expect(currentWork(host)).toEqual(before);
    await expect(
      callDirector(host, 'export', { kind: 'subtitles', cutId: cut.id }),
    ).rejects.toThrow('找不到精华版');
    await host.dispatch({ type: 'review_card', cardId: first.cardId, action: 'accept' });
    expect(currentWork(host)).toEqual({ ...before, cuts: [cut] });
    const outline = VideoToolSchemas.get_work_outline.output.parse(
      await callDirector(host, 'get_work_outline', {}),
    );
    expect(outline.cuts).toEqual([
      {
        id: cut.id,
        title: '回顾',
        aspectRatio: '9:16',
        segmentCount: 2,
        totalDurationTicks: 150000,
      },
    ]);
    const next = await edit(host, { type: 'set_cut', cut: { ...cut, title: '新版' } });
    expect(next.card.summary).toBe('更新精华版「新版」：2 段，共 0:02');
    const undo = (cardId: string) => host.dispatch({ type: 'review_card', cardId, action: 'undo' });
    await expect(undo(first.cardId)).rejects.toThrow(next.card.cardId.slice(0, 8));
    await undo(next.card.cardId);
    const extra = { ...cut, id: 'other' };
    const other = await edit(host, { type: 'set_cut', cut: extra });
    const removed = await edit(host, { type: 'remove_cut', cutId: cut.id });
    expect(currentWork(host).cuts).toEqual([extra]);
    await undo(removed.card.cardId);
    expect(currentWork(host).cuts).toEqual([cut, extra]);
    await undo(first.cardId);
    expect(currentWork(host).cuts).toEqual([extra]);
    await undo(other.card.cardId);
    expect(currentWork(host)).toEqual(before);
  });
});

it('两张卡并发新建同一版本时，旧卡不能变成未经重新确认的覆盖操作', async () => {
  await withMediaWork(async (host) => {
    await edit(host, add);
    const { card } = VideoToolSchemas.propose_timeline_edit.output.parse(
      await callDirector(host, 'propose_timeline_edit', { summary: '旧卡', commands: [setCut] }),
    );
    const newer = { ...cut, title: '后来的版本' };
    await edit(host, { type: 'set_cut', cut: newer });
    await expect(
      host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'accept' }),
    ).rejects.toThrow('精华版');
    expect(currentWork(host).cuts).toEqual([newer]);
  });
});

it('待审精华版的局部视频预览和正式导出均传递清单与画幅，字幕按段取交集', async () => {
  const jobs: unknown[] = [];
  await withMediaWork(
    async (host, dir) => {
      await edit(host, add);
      const { card } = VideoToolSchemas.propose_timeline_edit.output.parse(
        await callDirector(host, 'propose_timeline_edit', { summary: '提案', commands: [setCut] }),
      );
      const preview = PreviewBranches.video.output.parse(
        await callDirector(host, 'preview', {
          mode: 'video',
          cardId: card.cardId,
          cutId: cut.id,
          fps: 20,
          startSec: 0.5,
        }),
      );
      expect(preview).toMatchObject({ startSec: 0.5, endSec: 2.5, aspectRatio: '9:16' });
      expect(currentWork(host).cuts).toBeUndefined();
      expect(jobs[0]).toMatchObject({
        cutId: 'short',
        clipWindow: { startFrame: 10, endFrame: 50 },
      });
      await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'accept' });
      await callDirector(host, 'export', { kind: 'video', cutId: cut.id });
      expect(jobs[1]).toMatchObject({ cutId: 'short', aspectRatio: '9:16' });
      for (const format of ['srt', 'vtt']) {
        const output = ExportBranches.subtitles.output.parse(
          await callDirector(host, 'export', { kind: 'subtitles', cutId: cut.id, format }),
        );
        expect(output.cueCount).toBe(2);
        const text = readFileSync(join(dir, output.outputPath), 'utf8').replaceAll(',', '.');
        expect(text).toContain('00:00:00.000 --> 00:00:01.000\n一屏跨越切点');
        expect(text).toContain('00:00:01.000 --> 00:00:02.500\n一屏跨越切点');
      }
    },
    {
      exportWork: async (_work, preset, path, _signal, _progress, _directory, options) => {
        if (!path) throw new Error('缺少导出路径');
        jobs.push({ ...preset, ...options });
        writeFileSync(path, 'test');
        return path;
      },
    },
  );
});

it('发布文案按精华版映射章节，拒绝首章不为零、片外、被删区间、链接越界', async () => {
  await withMediaWork(async (host, dir, root) => {
    await edit(host, add);
    await edit(host, setCut);
    const publish = (ticks: number[], cutId?: string) =>
      callDirector(host, 'export', {
        kind: 'publish_text',
        title: '一次出片',
        description: '两段简介',
        tags: ['剪辑', '#回顾'],
        chapters: ticks.map((atTick, i) => ({ atTick, title: '章节' + i })),
        cutId,
      });
    await expect(publish([])).rejects.toThrow('00:00');
    await expect(publish([1])).rejects.toThrow('00:00');
    await expect(publish([0, 240000])).rejects.toThrow('作品时长');
    await expect(publish([30000, 90000], cut.id)).rejects.toThrow('不在精华版');
    await expect(publish([30000, 30001], cut.id)).rejects.toThrow('递增');
    const { outputPath } = ExportBranches.publish_text.output.parse(
      await publish([30000, 150000], cut.id),
    );
    expect(outputPath).toMatch(/^exports\/[^/]+-发布文案\.txt$/);
    expect(readFileSync(join(dir, outputPath), 'utf8')).toBe(
      '一次出片\n\n两段简介\n\n#剪辑 #回顾\n\n00:00 章节0\n00:01 章节1\n',
    );
    const all = ExportBranches.publish_text.output.parse(await publish([0, 150000]));
    expect(all.outputPath).toContain('发布文案-2.txt');
    expect(readFileSync(join(dir, all.outputPath), 'utf8')).toContain('00:02 章节1');
    const dest = join(root, 'outside');
    mkdirSync(dest);
    rmSync(join(dir, 'exports'), { recursive: true });
    symlinkSync(dest, join(dir, 'exports'), 'junction');
    await expect(publish([0])).rejects.toThrow('链接');
    expect(readdirSync(dest)).toEqual([]);
  });
});
it('封面限字、选帧、画幅和候选模式的输入校验不写文件', async () => {
  await withMediaWork(async (host, dir) => {
    const cover = (input: object) => callDirector(host, 'export', { kind: 'cover', ...input });
    const files = () => (existsSync(join(dir, 'exports')) ? readdirSync(join(dir, 'exports')) : []);
    expect(await cover({})).toEqual({ candidates: [] });
    for (const bad of [
      { atTick: 0 },
      { title: '字'.repeat(17) },
      { subtitle: '字'.repeat(25) },
      { title: '标题', atTick: 1 },
      { aspectRatios: ['9:16', '9:16'] },
      { outputPath: '../a.png' },
    ])
      await expect(cover(bad)).rejects.toThrow();
    expect(files()).toEqual([]);
  });
});
it('分数帧率只在整条清单末尾取整，预览跨切点时音频源窗和淡变仍与全片对齐', () => {
  const fps = { numerator: 24000, denominator: 1001 };
  const segments = Array.from({ length: 100 }, (_, i) => ({
    startTick: i * 120000,
    endTick: i * 120000 + TICKS_PER_SECOND,
  }));
  const plan = planCutExport({ ...cut, segments }, fps);
  expect(plan.totalFrames).toBe(2398);
  for (const i of [0, 1, 12, 99]) {
    const { startFrame } = tickRangeToFrameBounds(
      { startTick: i * 60000, endTick: (i + 1) * 60000 },
      fps,
    );
    const tick = frameToTickRange(plan.sourceFrame(startFrame), fps).startTick;
    expect(Math.abs(tick - i * 120000)).toBeLessThan(2504);
  }
  const preview = planCutExport(
    cut,
    { numerator: 20, denominator: 1 },
    { startFrame: 19, endFrame: 21 },
  );
  expect(preview.audio).toMatchObject([
    { startSeconds: 1.45, endSeconds: 1.5, offsetSeconds: 0, fadeOutSeconds: 0.08 },
    { startSeconds: 2.5, endSeconds: 2.55, offsetSeconds: 0.05, fadeInSeconds: 0.08 },
  ]);
});

it('原片切点在帧间时，精华版首帧不得借用切点前的画面', () => {
  const fps = { numerator: 30, denominator: 1 };
  const plan = planCutExport({ ...cut, segments: [{ startTick: 60001, endTick: 120001 }] }, fps);
  expect(plan.sourceFrame(0)).toBe(31);
  expect(plan.sourceFrame(29)).toBe(60);
});

it('长作品名的精华版与完整版默认字幕文件名不同', async () => {
  await withMediaWork(async (host, _dir, root) => {
    await host.dispatch({
      type: 'create_work',
      directory: join(root, 'long'),
      title: '长'.repeat(45),
    });
    await edit(host, add);
    await edit(host, setCut);
    const subtitles = async (cutId?: string) =>
      ExportBranches.subtitles.output.parse(
        await callDirector(host, 'export', { kind: 'subtitles', format: 'srt', cutId }),
      ).outputPath;
    const full = await subtitles();
    const short = await subtitles(cut.id);
    expect(short).not.toBe(full);
    expect(short).toContain('-回顾.srt');
  });
});
