import { createHash } from 'node:crypto';
import { fixtureLink } from '../../__tests__/fixture-link.js';
import { existsSync, linkSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { planCaptureIdleTrim } from '../capture-edit.js';
import type { CaptureEvents } from '@linetest/contracts';
import {
  nativeCaptureRunner,
  type CaptureRunner,
  type CaptureTarget,
} from '../mac-capture-runner.js';
import {
  applyFixture,
  acceptEdit,
  currentWork,
  withMediaWork,
} from '../../../__tests__/fixtures/media-fixtures.js';

const start = { type: 'start_capture', countdownSeconds: 0, windowId: 12, windowTitle: '示例窗口' };
const stop = { type: 'stop_capture', autoZoom: true };
const events: CaptureEvents = {
  schemaVersion: 1,
  fps: 30,
  durationTicks: 720_000,
  clicks: [
    { tick: 3000, x: 0.4, y: 0.6 },
    { tick: 5000, x: 0.44, y: 0.64 },
    { tick: 450_000, x: 1, y: 0 },
  ],
  idleSpans: [
    { startTick: 60_000, endTick: 240_000 },
    { startTick: 510_000, endTick: 690_000 },
  ],
};
const video = Buffer.concat(
  ['ftyp', 'mdat', 'moov'].map((type) => {
    const box = Buffer.alloc(12);
    box.writeUInt32BE(box.length);
    box.write(type, 4);
    return box;
  }),
);

function gate() {
  let accept = () => {};
  let fail: (error: Error) => void = () => {};
  const promise = new Promise<void>((resolve, reject) => {
    accept = resolve;
    fail = reject;
  });
  return { promise, accept, fail };
}

function synthetic(
  options: {
    manualReady?: boolean;
    hungStop?: boolean;
    finish?: (paths: CaptureTarget) => void;
  } = {},
) {
  const ready = gate(),
    closed = gate(),
    launched = gate();
  const kill = vi.fn(() => closed.fail(Error('已终止')));
  let target: CaptureTarget;
  const runner: CaptureRunner = {
    list: async () => [],
    focusWindow: vi.fn(async () => {}),
    start(paths) {
      target = paths;
      writeFileSync(paths.output, '临时画面');
      writeFileSync(paths.events, '{');
      launched.accept();
      if (!options.manualReady) ready.accept();
      return {
        ready: ready.promise,
        finished: closed.promise,
        kill,
        stop() {
          if (options.hungStop) return;
          writeFileSync(paths.output, video);
          writeFileSync(paths.events, JSON.stringify(events));
          options.finish?.(paths);
          closed.accept();
        },
      };
    },
  };
  return { runner, ready, closed, launched, kill, paths: () => target };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it('首帧就绪才发布录制状态，停止后一次入库和入轨，撤销/重做都保留原件', async () => {
  const f = synthetic({ manualReady: true });
  await withMediaWork(
    async (host, dir) => {
      const broadcast = vi.fn();
      host.subscribe(broadcast);
      const starting = host.dispatch({ ...start, insertAtTick: 240 });
      await f.launched.promise;
      expect(host.getSnapshot().capture).toEqual({ status: 'idle' });
      await expect(host.dispatch(start)).rejects.toThrow('已有录制');
      f.ready.accept();
      await starting;
      expect(host.getSnapshot().capture).toMatchObject({
        status: 'recording',
        windowTitle: start.windowTitle,
        windowId: 12,
        startedAtMs: expect.any(Number),
      });
      await host.dispatch(stop);
      expect(host.getSnapshot()).toMatchObject({ capture: { status: 'idle' }, undoCount: 1 });
      const work = currentWork(host),
        asset = work.assets[0],
        clip = work.tracks[0]?.clips[0];
      if (!asset || !clip || asset.location.kind !== 'archived') throw Error('缺少录制资产');
      expect(asset).toMatchObject({
        kind: 'video',
        durationTicks: 720_000,
        licenseStatus: 'owned',
        sha256: createHash('sha256').update(video).digest('hex'),
      });
      expect(asset.location.path).toMatch(/^assets\/captures\/cap-[0-9a-f]+\.mp4$/);
      expect(readFileSync(join(dir, asset.location.path))).toEqual(video);
      expect(clip).toMatchObject({
        range: { startTick: 240, endTick: 720240 },
        takes: [{ payload: { kind: 'media', assetId: asset.id } }],
        effects: [
          { kind: 'cursor', showClicks: true, smoothing: 0.6 },
          { kind: 'zoom', scale: 1.35, range: { startTick: 3000, endTick: 87000 } },
          { kind: 'zoom', scale: 1.35, range: { startTick: 450000, endTick: 534000 } },
        ],
      });
      const zoom = clip.effects[1];
      if (zoom?.kind !== 'zoom') throw Error('缺少推近中心');
      expect(zoom.region.x + zoom.region.width / 2).toBeCloseTo(0.42);
      expect(zoom.region.y + zoom.region.height / 2).toBeCloseTo(0.62);
      expect(await host.readCaptureEvents(asset.id)).toEqual(events);
      expect(broadcast.mock.lastCall?.[0]).toMatchObject({
        capture: { status: 'idle' },
        undoCount: 1,
      });
      await host.dispatch({ type: 'undo' });
      expect(currentWork(host).assets).toEqual([]);
      expect(existsSync(f.paths().output)).toBe(true);
      await host.dispatch({ type: 'redo' });
      expect(currentWork(host)).toEqual(work);
    },
    { captureRunner: f.runner },
  );
});

it('按原片时间拆段补位，保留源区间、光标和原片，裁剪一次可撤销且定稿后拒绝', async () => {
  const f = synthetic();
  await withMediaWork(
    async (host) => {
      await host.dispatch({ ...start, insertAtTick: 5000 });
      await host.dispatch(stop);
      const before = currentWork(host),
        clip = before.tracks[0]?.clips[0],
        asset = before.assets[0];
      if (!clip || !asset) throw Error('缺少录制片段');
      const editor = host['current']?.editor;
      if (!editor) throw Error('缺少作品编辑器');
      await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: clip.id } });
      await expect(planCaptureIdleTrim(editor, clip.id)).rejects.toThrow('定稿锁');
      await host.dispatch({ type: 'undo' });
      const { commands, trimmedSpanCount } = await planCaptureIdleTrim(editor, clip.id);
      expect(trimmedSpanCount).toBe(2);
      await acceptEdit(host, 'edit_timeline', { summary: '裁掉录屏等待', commands });
      expect(host.getSnapshot().undoCount).toBe(2);
      const clips = currentWork(host).tracks[0]?.clips ?? [];
      expect(clips.map((c) => c.range)).toEqual([
        { startTick: 5000, endTick: 65000 },
        { startTick: 65000, endTick: 335000 },
        { startTick: 335000, endTick: 365000 },
      ]);
      expect(clips.map((c) => c.takes[0]?.payload)).toMatchObject([
        { assetId: asset.id, sourceRange: { startTick: 0, endTick: 60000 } },
        { assetId: asset.id, sourceRange: { startTick: 240000, endTick: 510000 } },
        { assetId: asset.id, sourceRange: { startTick: 690000, endTick: 720000 } },
      ]);
      expect(clips.every((c) => c.effects.some((e) => e.kind === 'cursor'))).toBe(true);
      const middle = clips[1];
      if (!middle) throw Error('缺少中段');
      expect(await planCaptureIdleTrim(editor, middle.id)).toEqual({
        commands: [],
        trimmedSpanCount: 0,
      });
      expect(host.getSnapshot().undoCount).toBe(2);
      expect(readFileSync(f.paths().output)).toEqual(video);
      await host.dispatch({ type: 'undo' });
      expect(currentWork(host)).toEqual(before);
    },
    { captureRunner: f.runner },
  );
});

it('枚举或读取只接受窄桥数据，旧数组旁车兼容，拒绝软链接与硬链接', async () => {
  const f = synthetic();
  await withMediaWork(
    async (host, dir, root) => {
      await host.dispatch({ ...start, insertAtTick: 0 });
      await host.dispatch({ type: 'stop_capture', autoCursor: false });
      const work = currentWork(host),
        asset = work.assets[0];
      if (!asset) throw Error('缺少录制资产');
      expect(work.tracks[0]?.clips[0]?.effects).toEqual([]);
      await expect(host.readCaptureEvents('../events.json')).rejects.toThrow('素材未登记');
      const path = f.paths().events;
      writeFileSync(path, JSON.stringify(events.clicks));
      expect(await host.readCaptureEvents(asset.id)).toEqual({
        schemaVersion: 1,
        clicks: events.clicks,
        idleSpans: [],
      });
      rmSync(path);
      expect(await host.readCaptureEvents(asset.id)).toEqual({
        schemaVersion: 1,
        clicks: [],
        idleSpans: [],
      });
      const outside = join(root, 'synthetic.json');
      writeFileSync(outside, JSON.stringify(events));
      fixtureLink(outside, path);
      await expect(host.readCaptureEvents(asset.id)).rejects.toThrow('链接');
      rmSync(path);
      linkSync(outside, path);
      await expect(host.readCaptureEvents(asset.id)).rejects.toThrow('独立文件');
      expect(readdirSync(join(dir, 'assets/captures'))).toHaveLength(2);
    },
    { captureRunner: f.runner },
  );
});

it.each(['cancel_capture', 'close_work', 'quit'])('%s 等待进程关闭并删除半成品', async (action) => {
  const f = synthetic();
  await withMediaWork(
    async (host, dir) => {
      await host.dispatch(start);
      writeFileSync(f.paths().events + '.tmp', '尚未完成');
      if (action === 'quit') await host.close();
      else await host.dispatch({ type: action });
      expect(f.kill).toHaveBeenCalledOnce();
      expect(readdirSync(join(dir, 'assets/captures'))).toEqual([]);
      expect(host.getSnapshot()).toMatchObject({ capture: { status: 'idle' }, undoCount: 0 });
    },
    { captureRunner: f.runner },
  );
});

it('未指定入点时只登记录屏和旁车，已有主轨保持不变，显式入轨默认只附加光标', async () => {
  const f = synthetic();
  await withMediaWork(
    async (host) => {
      applyFixture(host, {
        type: 'add_clip',
        trackId: 'main',
        clip: {
          id: 'before',
          title: '片头',
          range: { startTick: 100, endTick: 130100 },
          activeTakeId: 'a',
          takes: [
            {
              id: 'a',
              label: '片头',
              payload: { kind: 'primitive_scene', objects: [], actions: [] },
            },
          ],
        },
      });
      const tracks = currentWork(host).tracks;
      await host.dispatch(start);
      await host.dispatch({ type: 'stop_capture' });
      expect(currentWork(host).tracks).toEqual(tracks);
      expect(host.getSnapshot().lastCapturedClipId).toBeUndefined();
      const [asset] = currentWork(host).assets;
      if (!asset) throw Error('缺少录制资产');
      expect(await host.readCaptureEvents(asset.id)).toEqual(events);
      await host.dispatch({ type: 'undo' });
      expect(currentWork(host).assets).toEqual([]);
      expect(currentWork(host).tracks).toEqual(tracks);
      await host.dispatch({ ...start, insertAtTick: 130100 });
      await host.dispatch({ type: 'stop_capture' });
      const clip = currentWork(host).tracks[0]?.clips[1];
      expect(clip?.range).toEqual({ startTick: 130100, endTick: 850100 });
      expect(clip?.effects.map((e) => e.kind)).toEqual(['cursor']);
    },
    { captureRunner: f.runner },
  );
});

it('停止录制尚未完成时关闭作品，旧结果不能入库', async () => {
  const f = synthetic({ hungStop: true });
  await withMediaWork(
    async (host, dir) => {
      await host.dispatch(start);
      const stopping = expect(host.dispatch(stop)).rejects.toThrow();
      await host.dispatch({ type: 'close_work' });
      await stopping;
      expect(f.kill).toHaveBeenCalledOnce();
      await host.dispatch({ type: 'open_work', directory: dir });
      expect(currentWork(host).assets).toEqual([]);
      expect(readdirSync(join(dir, 'assets/captures'))).toEqual([]);
    },
    { captureRunner: f.runner },
  );
});

it('关闭作品可以打断仍在等待首帧的录制', async () => {
  const f = synthetic({ manualReady: true });
  await withMediaWork(
    async (host, dir) => {
      const starting = expect(host.dispatch(start)).rejects.toThrow();
      await f.launched.promise;
      await host.dispatch({ type: 'close_work' });
      await starting;
      expect(f.kill).toHaveBeenCalledOnce();
      expect(readdirSync(join(dir, 'assets/captures'))).toEqual([]);
    },
    { captureRunner: f.runner },
  );
});

it('录制中子进程意外退出立即复位，保留具体错误原因', async () => {
  const f = synthetic();
  await withMediaWork(
    async (host, dir) => {
      await host.dispatch(start);
      f.closed.fail(Error('目标窗口已关闭'));
      await vi.waitFor(() => expect(readdirSync(join(dir, 'assets/captures'))).toHaveLength(0));
      await expect(host.dispatch(stop)).rejects.toThrow('目标窗口已关闭');
      expect(host.getSnapshot()).toMatchObject({ capture: { status: 'idle' }, undoCount: 0 });
    },
    { captureRunner: f.runner },
  );
});

it.each(['movie', 'events', 'duration'])('停止时发现 %s 不完整就回收，不写入历史', async (kind) => {
  const f = synthetic({
    finish(paths) {
      if (kind === 'movie') writeFileSync(paths.output, video.subarray(0, -2));
      else if (kind === 'events') rmSync(paths.events);
      else writeFileSync(paths.events, JSON.stringify({ ...events, durationTicks: 2 }));
    },
  });
  await withMediaWork(
    async (host, dir) => {
      await host.dispatch(start);
      await expect(host.dispatch(stop)).rejects.toThrow();
      expect(readdirSync(join(dir, 'assets/captures'))).toEqual([]);
      expect(host.getSnapshot()).toMatchObject({ capture: { status: 'idle' }, undoCount: 0 });
    },
    { captureRunner: f.runner },
  );
});

it.each(['start', 'stop'])('%s 超时后强制回收工具，允许重新使用工作台', async (phase) => {
  const f = synthetic({ manualReady: phase === 'start', hungStop: true });
  await withMediaWork(
    async (host, dir) => {
      vi.useFakeTimers();
      if (phase === 'stop') await host.dispatch(start);
      const failed = expect(host.dispatch(phase === 'start' ? start : stop)).rejects.toThrow(
        '超时',
      );
      await vi.advanceTimersByTimeAsync(16_000);
      await failed;
      expect(f.kill).toHaveBeenCalledOnce();
      expect(readdirSync(join(dir, 'assets/captures'))).toEqual([]);
      vi.useRealTimers();
    },
    { captureRunner: f.runner },
  );
});

it.runIf(process.platform === 'darwin')(
  '通过可执行入口处理窗口 JSON、首帧、完成回执及宿主 PID',
  async () => {
    await withMediaWork(
      async (host, _dir, root) => {
        const bin = join(root, 'synthetic-capture.cjs');
        const row = { windowId: 12, appName: '测试', title: '测试窗口', width: 1280, height: 800 };
        const script = `#!/usr/bin/env node
const fs = require('node:fs'), a = process.argv, value = k => a[a.indexOf(k)+1];
if (a[2] === 'focus-window') process.exit(value('--window-id') === '12' && value('--pid') === '271' ? 0 : 3);
if (Number(value('--exclude-pid')) !== process.ppid) process.exit(2);
if (a[2] === 'list-windows') console.log(JSON.stringify([${JSON.stringify(row)}]));
else {
  if (value('--window-id') !== '12') process.exit(3);
  process.stdout.write('{"event":"rea'); setImmediate(()=>console.log('dy"}'));
  process.stdin.once('data', data=>{
    if (data.toString() !== 'stop\\n') process.exit(4);
    fs.writeFileSync(value('--output'),Buffer.from('${video.toString('base64')}','base64'));
    fs.writeFileSync(value('--events'),${JSON.stringify(JSON.stringify(events))});
    console.log('{"event":"completed"}');
  });
}`;
        writeFileSync(bin, script, { mode: 0o700 });
        vi.stubEnv('LINETEST_MAC_CAPTURE_BIN', bin);
        expect(await host.listCaptureWindows()).toEqual([row]);
        await host.dispatch({ ...start, pid: 271 });
        await host.dispatch(stop);
        expect(host.getSnapshot().undoCount).toBe(1);
        writeFileSync(bin, script.replace('"width":1280', '"width":0'));
        await expect(host.listCaptureWindows()).rejects.toThrow();
        writeFileSync(bin, '#!/bin/sh\necho 请启用屏幕录制 >&2\nexit 1\n');
        await expect(host.dispatch(start)).rejects.toThrow('请启用屏幕录制');
      },
      { captureRunner: nativeCaptureRunner },
    );
  },
);

it('默认倒数三秒才开录，倒计时与录制中重拍都沿用目标和入轨选项', async () => {
  vi.useFakeTimers();
  const first = synthetic(),
    second = synthetic();
  const startProcess = vi
    .fn()
    .mockImplementationOnce(first.runner.start)
    .mockImplementationOnce(second.runner.start);
  const runner = { ...first.runner, start: startProcess };
  await withMediaWork(
    async (host, dir) => {
      await host.dispatch({
        type: 'start_capture',
        windowId: 12,
        windowTitle: '节点编辑器',
        pid: 321,
        insertAtTick: 240,
        autoCursor: false,
        autoZoom: true,
      });
      const expectCount = (remainingSeconds: number) =>
        expect(host.getSnapshot().capture).toMatchObject({ status: 'countdown', remainingSeconds });
      expectCount(3);
      await vi.advanceTimersByTimeAsync(1000);
      expectCount(2);
      await host.dispatch({ type: 'retake_capture' });
      expectCount(3);
      await vi.advanceTimersByTimeAsync(2000);
      expectCount(1);
      expect(startProcess).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(host.getSnapshot().capture).toMatchObject({
        status: 'recording',
        autoCursor: false,
        autoZoom: true,
      });
      const changes: string[] = [];
      host.subscribe((s) => changes.push(s.capture.status));
      await host.dispatch({ type: 'retake_capture' });
      expect(changes).not.toContain('idle');
      expectCount(3);
      expect(existsSync(first.paths().output)).toBe(false);
      expect(existsSync(first.paths().events)).toBe(false);
      expect(host.getSnapshot().undoCount).toBe(0);
      await vi.advanceTimersByTimeAsync(3000);
      expect(runner.focusWindow).toHaveBeenCalledTimes(3);
      expect(runner.focusWindow).toHaveBeenCalledWith(12, 321, expect.any(AbortSignal));
      await host.dispatch({ type: 'stop_capture' });
      expect(readdirSync(join(dir, 'assets/captures'))).toHaveLength(2);
      const saved = currentWork(host).tracks[0]?.clips[0];
      expect(host.getSnapshot()).toMatchObject({ lastCapturedClipId: saved?.id, undoCount: 1 });
      expect(saved?.range.startTick).toBe(240);
      expect(saved?.effects.map((e) => e.kind)).toEqual(['zoom', 'zoom']);
    },
    { captureRunner: runner },
  );
});

it.each(['cancel_capture', 'stop_capture', 'close_work'])(
  '倒计时中 %s 会释放定时器且不创建临时文件',
  async (type) => {
    vi.useFakeTimers();
    const f = synthetic();
    const runner = { ...f.runner, start: vi.fn(f.runner.start) };
    await withMediaWork(
      async (host, dir) => {
        await host.dispatch({ ...start, countdownSeconds: 3 });
        await vi.advanceTimersByTimeAsync(1000);
        await host.dispatch({ type });
        await vi.advanceTimersByTimeAsync(4000);
        expect(host.getSnapshot().capture).toEqual({ status: 'idle' });
        expect(runner.start).not.toHaveBeenCalled();
        expect(readdirSync(join(dir, 'assets/captures'))).toEqual([]);
      },
      { captureRunner: runner },
    );
  },
);

it('置前失败仍可不倒数开录，停止覆盖项只改变指定特效', async () => {
  const f = synthetic(),
    focusWindow = vi.fn(async () => {
      throw new Error('无法激活');
    });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await withMediaWork(
      async (host) => {
        await host.dispatch({ ...start, insertAtTick: 0, pid: 123, autoZoom: true });
        expect(focusWindow).toHaveBeenCalledWith(12, 123, expect.any(AbortSignal));
        expect(host.getSnapshot().capture.status).toBe('recording');
        await host.dispatch({ type: 'stop_capture', autoCursor: false });
        expect(currentWork(host).tracks[0]?.clips[0]?.effects.map((e) => e.kind)).toEqual([
          'zoom',
          'zoom',
        ]);
      },
      { captureRunner: { ...f.runner, focusWindow } },
    );
  } finally {
    warn.mockRestore();
  }
});

it('目标置前命令未完成时照常递减，取消后迟到的回执不会录制', async () => {
  vi.useFakeTimers();
  const focused = gate(),
    f = synthetic();
  const runner = { ...f.runner, start: vi.fn(f.runner.start), focusWindow: () => focused.promise };
  await withMediaWork(
    async (host) => {
      await host.dispatch({ ...start, countdownSeconds: 2 });
      await vi.advanceTimersByTimeAsync(1000);
      expect(host.getSnapshot().capture).toMatchObject({
        status: 'countdown',
        remainingSeconds: 1,
      });
      await host.dispatch({ type: 'cancel_capture' });
      focused.accept();
      await vi.advanceTimersByTimeAsync(2000);
      expect(runner.start).not.toHaveBeenCalled();
      expect(host.getSnapshot().capture).toEqual({ status: 'idle' });
    },
    { captureRunner: runner },
  );
});
