import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { VideoToolSchemas } from '@linetest/contracts';
import { cachedHtmlLayout, clearHtmlLayouts } from '../html-layout-cache.js';
import { OffscreenFrameInspector } from '../offscreen-renderer.js';
import { unavailableFrames } from '../ports.js';
import { callDirector, withMediaWork } from './media-fixtures.js';

const viewport = { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 } as const;
const probe = { svg: '<svg/>', required: true, scrolls: [] };
const signal = new AbortController().signal;
const geometry = { nodes: [], overflow: [] };
afterEach(clearHtmlLayouts);

it('并发抽帧共享一次离屏准备，修改源码、视口、画幅或内容后重新测量，跨作品清空', async () => {
  const measure = vi.fn(async () => geometry);
  const read = () => cachedHtmlLayout('source', viewport, probe, signal, measure);
  const [a, b] = await Promise.all([read(), read()]);
  expect(a).toBe(b);
  expect(measure).toHaveBeenCalledTimes(1);
  await cachedHtmlLayout('changed', viewport, probe, signal, measure);
  await cachedHtmlLayout('source', { ...viewport, widthPx: 1280 }, probe, signal, measure);
  await cachedHtmlLayout('source', { ...viewport, aspectRatio: '9:16' }, probe, signal, measure);
  await cachedHtmlLayout('source', viewport, { ...probe, svg: 'other' }, signal, measure);
  expect(measure).toHaveBeenCalledTimes(5);
  clearHtmlLayouts();
  await read();
  expect(measure).toHaveBeenCalledTimes(6);
  for (let i = 0; i < 256; i++) await cachedHtmlLayout(String(i), viewport, probe, signal, measure);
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

it('预览测量只按片段和帧号读取已核验的暂存快照，未用目标镜头的帧不派发测量', async () => {
  const measureHtml = vi
    .fn<(source: string) => Promise<typeof geometry>>()
    .mockResolvedValue(geometry);
  const clear = vi.fn();
  await withMediaWork(
    async (host, dir) => {
      const code = `export function renderFrame({localFrame}){return {
      html:'<b data-lt-id="save">ORIGINAL</b>',camera:localFrame===0?{target:'save'}:undefined
    }}`;
      const { card } = VideoToolSchemas.propose_custom_scene.output.parse(
        await callDirector(host, 'propose_custom_scene', {
          runtime: 'html',
          code,
          summary: '保存',
          fileName: 'save.ts',
          label: '保存',
          takeId: 'first',
          durationTicks: 120000,
          clickSound: false,
        }),
      );
      const path = card.stagingScenePaths?.[0];
      if (!path) throw new Error('缺少暂存路径');
      await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'preview' });
      const clipId = host['current']?.editor.view().work.tracks.flatMap((t) => t.clips)[0]?.id;
      expect(clipId).toBeTruthy();
      measureHtml.mockClear();
      const query = { clipId, frameIndex: 0 };
      for (const invalid of [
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
      expect(await host.readCustomScene(query)).toEqual(geometry);
      expect(measureHtml.mock.calls[0]?.[0]).toContain('ORIGINAL');
      writeFileSync(join(dir, path), code);
      await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'reject' });
      expect(await host.readCustomScene(query)).toBeNull();
      expect(measureHtml).toHaveBeenCalledOnce();
    },
    { frames: { ...unavailableFrames, measureHtml, clearHtmlLayouts: clear } },
  );
  expect(clear).toHaveBeenCalled();
});
