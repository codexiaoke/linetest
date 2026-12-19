import { waitForVideo } from '../../__tests__/fixtures/director-export.js';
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
import { TICKS_PER_SECOND, VideoToolSchemas, type WorkCut } from '@linetest/contracts';
import { frameToTickRange, tickRangeToFrameBounds } from '@linetest/core';
import { expect, it } from 'vitest';
import { sliceAudioInputsForWindow } from '../../domains/export/media-exporter.js';
import { planCutExport, positionCutAudio } from '../../domains/export/cut-export.js';
import type { WorkbenchHostController } from '../../workbench/workbench-controller.js';
import {
  acceptCardRequest,
  acceptEdit,
  callDirector,
  currentWork,
  voiceClip,
  withMediaWork,
} from '../../__tests__/fixtures/media-fixtures.js';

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
  VideoToolSchemas.edit_timeline.output.options[0].parse(
    await acceptEdit(host, 'edit_timeline', { summary: '剪辑', commands: [command] }),
  );
const add = { type: 'add_clip', trackId: 'voice', clip: voiceClip('long', '一屏跨越切点', 0) };

it('清单从待审到按卡撤销，保留独立版本，拦截后来改过同一版本的卡', async () => {
  await withMediaWork(async (host) => {
    await edit(host, add);
    const before = currentWork(host);
    const first = VideoToolSchemas.edit_timeline.output.options[0].parse(
      await callDirector(host, 'edit_timeline', { summary: '提案', commands: [setCut] }),
    ).card;
    expect(first.summary).toBe('新建精华版「回顾」：2 段，共 0:02');
    expect(currentWork(host)).toEqual(before);
    await expect(
      callDirector(host, 'export_work', { kind: 'subtitles', cutId: cut.id }),
    ).rejects.toThrow('找不到精华版');
    await host.dispatch(acceptCardRequest(host, first.cardId));
    expect(currentWork(host)).toEqual({ ...before, cuts: [cut] });
    const outline = VideoToolSchemas.inspect_work.output.parse(
      await callDirector(host, 'inspect_work', {}),
    );
    expect(outline.outline?.cuts).toEqual([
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
    const { card } = VideoToolSchemas.edit_timeline.output.options[0].parse(
      await callDirector(host, 'edit_timeline', { summary: '旧卡', commands: [setCut] }),
    );
    const newer = { ...cut, title: '后来的版本' };
    await edit(host, { type: 'set_cut', cut: newer });
    await expect(host.dispatch(acceptCardRequest(host, card.cardId))).rejects.toThrow('精华版');
    expect(currentWork(host).cuts).toEqual([newer]);
  });
});

it('待审精华版的局部视频预览和正式导出均传递清单与画幅，字幕按段取交集', async () => {
  const jobs: unknown[] = [];
  await withMediaWork(
    async (host, dir) => {
      await edit(host, add);
      const { card } = VideoToolSchemas.edit_timeline.output.options[0].parse(
        await callDirector(host, 'edit_timeline', { summary: '提案', commands: [setCut] }),
      );
      const preview = VideoToolSchemas.preview_canvas.output.options[1].parse(
        await callDirector(host, 'preview_canvas', {
          video: true,
          cardId: card.cardId,
          cutId: cut.id,
          fps: 20,
          rangeSec: [0.5, 2.5],
        }),
      );
      expect(preview).toMatchObject({ startSec: 0.5, endSec: 2.5, aspectRatio: '9:16' });
      expect(currentWork(host).cuts).toBeUndefined();
      expect(jobs[0]).toMatchObject({
        cutId: 'short',
        clipWindow: { startFrame: 10, endFrame: 50 },
      });
      await host.dispatch(acceptCardRequest(host, card.cardId));
      await waitForVideo((input) => callDirector(host, 'export_work', input), {
        kind: 'video',
        cutId: cut.id,
      });
      expect(jobs[1]).toMatchObject({ cutId: 'short', aspectRatio: '9:16' });
      for (const format of ['srt', 'vtt']) {
        const output = VideoToolSchemas.export_work.output.options[2].parse(
          await callDirector(host, 'export_work', { kind: 'subtitles', cutId: cut.id, format }),
        );
        expect(output.cueCount).toBe(2);
        const text = readFileSync(join(dir, output.outputPath), 'utf8').replaceAll(',', '.');
        expect(text).toContain('00:00:00.000 --> 00:00:01.000\n一屏跨越切点');
        expect(text).toContain('00:00:01.000 --> 00:00:02.500\n一屏跨越切点');
      }
    },
    {
      exportWork: async (_work, _directory, preset, options) => {
        if (!options.outputPath) throw new Error('缺少导出路径');
        jobs.push({ ...preset, ...options });
        writeFileSync(options.outputPath, 'test');
        return options.outputPath;
      },
    },
  );
});

it('发布文案按精华版映射章节，拒绝首章不为零、片外、被删区间、链接越界', async () => {
  await withMediaWork(async (host, dir, root) => {
    await edit(host, add);
    await edit(host, setCut);
    const publish = (ticks: number[], cutId?: string) =>
      callDirector(host, 'export_work', {
        kind: 'publish_text',
        title: '一次出片',
        description: '两段简介',
        tags: ['剪辑', '#回顾'],
        chapters: ticks.map((atTick, i) => ({ atSec: atTick / 60000, title: '章节' + i })),
        cutId,
      });
    await expect(publish([])).rejects.toThrow('chapters');
    await expect(publish([1])).rejects.toThrow('00:00');
    await expect(publish([0, 240000])).rejects.toThrow('作品时长');
    await expect(publish([30000, 90000], cut.id)).rejects.toThrow('不在精华版');
    await expect(publish([30000, 30001], cut.id)).rejects.toThrow('递增');
    const { outputPath } = VideoToolSchemas.export_work.output.options[5].parse(
      await publish([30000, 150000], cut.id),
    );
    expect(outputPath).toMatch(/^exports\/[^/]+-发布文案\.txt$/);
    expect(readFileSync(join(dir, outputPath), 'utf8')).toBe(
      '一次出片\n\n两段简介\n\n#剪辑 #回顾\n\n00:00 章节0\n00:01 章节1\n',
    );
    const all = VideoToolSchemas.export_work.output.options[5].parse(await publish([0, 150000]));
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
    const cover = (input: object) => callDirector(host, 'export_work', { kind: 'cover', ...input });
    const files = () => (existsSync(join(dir, 'exports')) ? readdirSync(join(dir, 'exports')) : []);
    expect(await cover({})).toEqual({ candidates: [] });
    for (const bad of [
      { atSec: 0 },
      { title: '字'.repeat(17) },
      { subtitle: '字'.repeat(25) },
      { title: '标题', atSec: 1 },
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
  expect(preview.frames).toEqual([
    { startFrame: 29, endFrame: 30 },
    { startFrame: 50, endFrame: 51 },
  ]);
  const full = preview.audio.map((window) => {
    const clip = {
      startSeconds: 0,
      sourceStartSeconds: window.startSeconds,
      sourceDurationSeconds: window.endSeconds - window.startSeconds,
      durationSeconds: window.endSeconds - window.startSeconds,
      gains: [],
      voice: false,
    };
    positionCutAudio(clip, window);
    return { clip };
  });
  const [left, right] = sliceAudioInputsForWindow(full, 0.95, 1.05);
  expect(left?.clip).toMatchObject({
    sourceStartSeconds: 1.45,
    startSeconds: 0,
    gains: [{ fadeOutSeconds: 0.08 }],
  });
  expect(right?.clip).toMatchObject({ sourceStartSeconds: 2.5, gains: [{ fadeInSeconds: 0.08 }] });
  expect(right?.clip.startSeconds).toBeCloseTo(0.05);
  expect(right?.clip.durationSeconds).toBeCloseTo(0.05);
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
      VideoToolSchemas.export_work.output.options[2].parse(
        await callDirector(host, 'export_work', { kind: 'subtitles', format: 'srt', cutId }),
      ).outputPath;
    const full = await subtitles();
    const short = await subtitles(cut.id);
    expect(short).not.toBe(full);
    expect(short).toContain('-回顾.srt');
  });
});

it('按实际导出帧率再校验一次，低帧率没有可用画面时不借切点前的帧', () => {
  const tiny = { ...cut, segments: [{ startTick: 60001, endTick: 61999 }] };
  expect(planCutExport(tiny, { numerator: 60, denominator: 1 }).sourceFrame(0)).toBe(61);
  expect(() => planCutExport(tiny, { numerator: 30, denominator: 1 }).sourceFrame(0)).toThrow(
    /第 1 段太短/,
  );
});

it('清洗后同名的精华版字幕独占默认文件名，显式文件名仍可替换', async () => {
  await withMediaWork(async (host, dir) => {
    await edit(host, add);
    for (const [id, title] of [
      ['a', '版本/A'],
      ['b', '版本:A'],
    ] as const)
      await edit(host, {
        ...setCut,
        cut: { ...cut, id, title, segments: cut.segments.slice(id === 'a' ? 0 : 1) },
      });
    const save = async (cutId: string, outputPath?: string) =>
      VideoToolSchemas.export_work.output.options[2].parse(
        await callDirector(host, 'export_work', { kind: 'subtitles', cutId, outputPath }),
      ).outputPath;
    const first = await save('a');
    const text = readFileSync(join(dir, first), 'utf8');
    const second = await save('b');
    expect(second).toBe(first.replace('.srt', '-2.srt'));
    expect(readFileSync(join(dir, first), 'utf8')).toBe(text);
    expect(await save('b', first)).toBe(first);
    expect(readFileSync(join(dir, first), 'utf8')).not.toBe(text);
  });
});

it('精华版跨切点的字幕按同一毫秒边界量化，丢弃 15 刻度的残句，计数和序号随之更新', async () => {
  await withMediaWork(async (host, dir) => {
    const first = voiceClip('first', '短句', 0);
    first.range.endTick = 60000;
    for (const clip of [first, voiceClip('second', '保留', 90000)])
      await edit(host, { ...add, clip });
    await edit(host, {
      ...setCut,
      cut: {
        ...cut,
        segments: [
          { startTick: 0, endTick: 15 },
          { startTick: 90000, endTick: 150000 },
        ],
      },
    });
    for (const format of ['srt', 'vtt']) {
      const out = VideoToolSchemas.export_work.output.options[2].parse(
        await callDirector(host, 'export_work', { kind: 'subtitles', cutId: cut.id, format }),
      );
      const text = readFileSync(join(dir, out.outputPath), 'utf8').replaceAll(',', '.');
      expect(text).toBe(
        (format === 'vtt' ? 'WEBVTT\n\n' : '1\n') + '00:00:00.000 --> 00:00:01.000\n保留\n',
      );
      expect(out.cueCount).toBe(1);
    }
  });
});

it('未指定精华版画幅时预览、视频和字幕使用竖屏作品画幅，可显式切换为横屏', async () => {
  const jobs: unknown[] = [];
  await withMediaWork(
    async (host) => {
      await edit(host, { type: 'set_aspect_ratio', aspectRatio: '9:16' });
      await edit(host, {
        ...add,
        clip: voiceClip('long', '这是需要切成两屏的竖版字幕测试文本', 0),
      });
      await edit(host, {
        ...setCut,
        cut: { id: cut.id, title: cut.title, segments: [{ startTick: 0, endTick: 240000 }] },
      });
      const target = { cutId: cut.id };
      expect(await callDirector(host, 'preview_canvas', { video: true, ...target })).toMatchObject({
        aspectRatio: '9:16',
      });
      await waitForVideo((input) => callDirector(host, 'export_work', input), {
        kind: 'video',
        ...target,
      });
      expect(jobs[1]).toMatchObject({ aspectRatio: '9:16', widthPx: 1080, heightPx: 1920 });
      const subtitle = { kind: 'subtitles', ...target };
      expect(await callDirector(host, 'export_work', subtitle)).toMatchObject({ cueCount: 2 });
      const preset = {
        aspectRatio: '16:9',
        widthPx: 320,
        heightPx: 180,
        format: 'mp4',
        fps: currentWork(host).fps,
      };
      await waitForVideo((input) => callDirector(host, 'export_work', input), {
        kind: 'video',
        ...target,
        preset,
      });
      expect(jobs[2]).toMatchObject(preset);
      await waitForVideo((input) => callDirector(host, 'export_work', input), {
        kind: 'video',
        ...target,
        aspectRatio: '16:9',
        resolution: '720p',
        fps: 60,
        normalizeLoudness: false,
      });
      expect(jobs[3]).toMatchObject({
        aspectRatio: '16:9',
        widthPx: 1280,
        heightPx: 720,
        fps: { numerator: 60, denominator: 1 },
        normalizeLoudness: false,
      });
      expect(
        await callDirector(host, 'export_work', { ...subtitle, aspectRatio: '16:9' }),
      ).toMatchObject({ cueCount: 1 });
    },
    {
      exportWork: async (_work, _directory, preset, options) => {
        if (!options.outputPath) throw new Error('缺少导出路径');
        jobs.push(preset);
        writeFileSync(options.outputPath, 'test');
        return options.outputPath;
      },
    },
  );
});
