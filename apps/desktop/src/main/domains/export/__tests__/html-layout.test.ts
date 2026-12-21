import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { VideoToolSchemas } from '@linetest/contracts';
import {
  cachedHtmlLayout,
  clearHtmlLayouts,
  clearHtmlLayoutsForScope,
} from '../html-layout-cache.js';
import { OffscreenFrameInspector } from '../offscreen-renderer.js';
import { unavailableFrames } from '../../../infra/ports.js';
import { callDirector, withMediaWork } from '../../../__tests__/fixtures/media-fixtures.js';

const viewport = { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 } as const;
const probe = { svg: '<svg/>', required: true, scrolls: [] };
const signal = new AbortController().signal;
const geometry = { nodes: [], overflow: [] };
afterEach(clearHtmlLayouts);

it('并发抽帧共享一次离屏准备，修改源码、视口、画幅或内容后重新测量，跨作品清空', async () => {
  const measure = vi.fn(async () => geometry);
  const read = () => cachedHtmlLayout({ source: 'source', viewport, probe, signal }, measure);
  const [a, b] = await Promise.all([read(), read()]);
  expect(a).toBe(b);
  expect(measure).toHaveBeenCalledTimes(1);
  await cachedHtmlLayout({ source: 'changed', viewport, probe, signal }, measure);
  await cachedHtmlLayout(
    { source: 'source', viewport: { ...viewport, widthPx: 1280 }, probe, signal },
    measure,
  );
  await cachedHtmlLayout(
    { source: 'source', viewport: { ...viewport, aspectRatio: '9:16' }, probe, signal },
    measure,
  );
  await cachedHtmlLayout(
    { source: 'source', viewport, probe: { ...probe, svg: 'other' }, signal },
    measure,
  );
  expect(measure).toHaveBeenCalledTimes(5);
  clearHtmlLayouts();
  await read();
  expect(measure).toHaveBeenCalledTimes(6);
  for (let i = 0; i < 256; i++) {
    await cachedHtmlLayout({ source: String(i), viewport, probe, signal }, measure);
  }
  await read();
  expect(measure).toHaveBeenCalledTimes(263);
});

it('离屏测量无响应时超时回退并释放窗口，下一次可重试且能主动取消', async () => {
  const dispose = vi.fn();
  const callPage = vi.fn(async () => new Promise<never>(() => {}));
  const inspector = new OffscreenFrameInspector(() => ({
    capture: async () => Buffer.alloc(0),
    callPage,
    dispose,
  }));
  expect(await inspector.measureHtml('A', viewport, probe, signal)).toBeNull();
  expect(dispose).toHaveBeenCalledOnce();
  const cancel = new AbortController();
  const task = inspector.measureHtml('A', viewport, probe, cancel.signal);
  await vi.waitFor(() => expect(callPage).toHaveBeenCalledTimes(2));
  cancel.abort(new Error('主动取消'));
  await expect(task).rejects.toThrow('主动取消');
  await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(2));
}, 8000);

it('预览测量只按片段、候选和帧号读取已核验的暂存快照，未用目标镜头的帧不派发测量', async () => {
  const measureHtml = vi
    .fn<(source: string) => Promise<typeof geometry>>()
    .mockResolvedValue(geometry);
  const clear = vi.fn();
  await withMediaWork(
    async (host, dir) => {
      const code = `export function renderFrame({localFrame}){return {
      html:'<b data-lt-id="save">ORIGINAL</b>',camera:localFrame===0?{target:'save'}:undefined
    }}`;
      const { card } = VideoToolSchemas.write_scene.output.parse(
        await callDirector(host, 'write_scene', {
          runtime: 'html',
          code,
          summary: '保存',
          fileName: 'save.ts',
          label: '保存',
          takeId: 'first',
          durationSec: 2,
          clickSound: false,
        }),
      );
      const path = card.stagingScenePaths?.[0];
      if (!path) throw new Error('缺少暂存路径');
      await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'preview' });
      const clipId = host['current']?.editor.view().work.tracks.flatMap((t) => t.clips)[0]?.id;
      expect(clipId).toBeTruthy();
      measureHtml.mockClear();
      const query = { clipId, takeId: 'first', frameIndex: 0 };
      for (const invalid of [
        { clipId, frameIndex: 0 },
        { ...query, takeId: 'other' },
        { ...query, path },
        { ...query, code },
        { ...query, clipId: 'other' },
        { ...query, frameIndex: -1 },
        { ...query, frameIndex: 1 },
      ]) {
        expect(await host.readCustomScene(invalid)).toBeNull();
      }
      expect(measureHtml).not.toHaveBeenCalled();
      writeFileSync(join(dir, path), code.replace('ORIGINAL', 'ALTERED'));
      expect(await host.readCustomScene(query)).toEqual({
        layout: geometry,
        digest: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
      expect(measureHtml.mock.calls[0]?.[0]).toContain('ORIGINAL');
      writeFileSync(join(dir, path), code);
      await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'reject' });
      expect(await host.readCustomScene(query)).toBeNull();
      expect(measureHtml).toHaveBeenCalledOnce();
    },
    {
      frames: {
        ...unavailableFrames,
        async measureHtml(source) {
          // 真实离屏检查器依赖实例；解构调用会丢失 this 并被查询入口降级为 null。
          expect(this.clearHtmlLayouts).toBe(clear);
          return measureHtml(source);
        },
        clearHtmlLayouts: clear,
      },
    },
  );
  expect(clear).not.toHaveBeenCalled();
});

it('排队也计入三秒总期限，队列满时拒绝额外测量，过期请求不再启动', async () => {
  const callPage = vi.fn(async () => new Promise<never>(() => {}));
  const inspector = new OffscreenFrameInspector(() => ({
    capture: async () => Buffer.alloc(0),
    callPage,
    dispose() {},
  }));
  // 同一时刻发出 18 项，统一触发到期，避免以机器的定时器抖动判断排队先后。
  const deadline = new AbortController();
  const timer = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
  try {
    const requests = Array.from({ length: 18 }, (_, i) =>
      inspector.measureHtml(String(i), viewport, probe, signal),
    );
    await vi.waitFor(() => expect(callPage).toHaveBeenCalledOnce());
    expect(timer).toHaveBeenCalledTimes(18);
    expect(timer).toHaveBeenCalledWith(3000);
    expect(await Promise.all(requests.slice(16))).toEqual([null, null]);
    deadline.abort();
    expect(await Promise.all(requests)).toEqual(requests.map(() => null));
    expect(callPage).toHaveBeenCalledOnce();
  } finally {
    timer.mockRestore();
    inspector.clearHtmlLayouts();
  }
}, 6000);

it('工作台快速拖动时取消同一候选的旧测量，只有最新帧写回', async () => {
  const measureHtml = vi
    .fn<NonNullable<typeof unavailableFrames.measureHtml>>()
    .mockResolvedValue(geometry);
  await withMediaWork(
    async (host) => {
      const { card } = VideoToolSchemas.write_scene.output.parse(
        await callDirector(host, 'write_scene', {
          runtime: 'html',
          summary: '拖动',
          fileName: 'drag.ts',
          label: '拖动',
          takeId: 'drag',
          durationSec: 2,
          clickSound: false,
          code: `export function renderFrame({localFrame}){return {html:'<b data-lt-id="save">'+localFrame+'</b>',camera:{target:'save'}}}`,
        }),
      );
      await host.dispatch({ type: 'review_card', action: 'preview', cardId: card.cardId });
      const clipId = host['current']?.editor.view().work.tracks.flatMap((t) => t.clips)[0]?.id;
      const query = { clipId, takeId: 'drag' };
      measureHtml.mockClear();
      measureHtml.mockImplementationOnce(
        async (_source, _view, _probe, signal) =>
          new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
      );
      const pending = host.readCustomScene({ ...query, frameIndex: 0 });
      await vi.waitFor(() => expect(measureHtml).toHaveBeenCalledOnce());
      const latest = await host.readCustomScene({ ...query, frameIndex: 1 });
      expect(measureHtml.mock.calls[0]?.[3].aborted).toBe(true);
      expect(await pending).toBeNull();
      expect(latest).toMatchObject({ layout: geometry });
    },
    { frames: { ...unavailableFrames, measureHtml } },
  );
});

it('满 256 项后保留刚命中的最早条目，淘汰最久未访问的条目', async () => {
  const measure = vi.fn(async () => geometry);
  const read = (id: number) =>
    cachedHtmlLayout({ source: String(id), viewport, probe, signal }, measure);
  const first = await read(0);
  for (let i = 1; i < 256; i++) await read(i);
  expect(await read(0)).toBe(first);
  await read(256);
  expect(await read(0)).toBe(first);
  expect(measure).toHaveBeenCalledTimes(257);
  await read(1);
  expect(measure).toHaveBeenCalledTimes(258);
});

it('相同布局按作品隔离，清理一个作品不影响其他作品或未指定作用域的调用', async () => {
  const measure = vi.fn(async () => geometry);
  const request = { source: 'same', viewport, probe, signal };
  const read = (scope: string) => cachedHtmlLayout({ ...request, scope }, measure);
  const original = await cachedHtmlLayout(request, measure);
  const a = await read('/work');
  const b = await read('/work/copy');
  expect(measure).toHaveBeenCalledTimes(3);
  clearHtmlLayoutsForScope('/work');
  expect(await read('/work')).not.toBe(a);
  expect(await read('/work/copy')).toBe(b);
  expect(await cachedHtmlLayout(request, measure)).toBe(original);
  expect(measure).toHaveBeenCalledTimes(4);
});

it('按作品清理后在途旧测量迟到的失败不会删除新条目', async () => {
  const request = { source: 'same', viewport, probe, signal, scope: '/work' };
  // 同一轮同步清理并重建，旧任务的失败回调在微任务内处理。
  const pending = cachedHtmlLayout(request, async () => {
    throw new Error('旧窗口已关闭');
  });
  clearHtmlLayoutsForScope(request.scope);
  const measure = vi.fn(async () => geometry);
  const fresh = await cachedHtmlLayout(request, measure);
  expect(await pending).toBeNull();
  expect(await cachedHtmlLayout(request, measure)).toBe(fresh);
  expect(measure).toHaveBeenCalledOnce();
});

it('播放只测一次航点，抽帧审计另测当前页，相同布局共用缓存', async () => {
  const measure = vi.fn(async () => geometry);
  const arrival = { svg: 'at', scrolls: [] };
  const read = (svg: string, audit = false) =>
    cachedHtmlLayout(
      {
        source: 'moving',
        viewport,
        probe: { svg, scrolls: [], required: false, arrival },
        signal,
      },
      measure,
      audit,
    );
  expect(await read('after')).toEqual({ ...geometry, arrivalNodes: [] });
  await read('later');
  expect(measure).toHaveBeenCalledExactlyOnceWith({ ...arrival, required: true });
  await read('at', true);
  await read('later', true);
  expect(measure).toHaveBeenCalledTimes(2);
  expect(measure).toHaveBeenLastCalledWith({ svg: 'later', scrolls: [], required: false });
});
