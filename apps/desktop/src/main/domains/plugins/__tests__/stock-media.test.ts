import { afterEach, expect, it, vi } from 'vitest';
import * as raster from '../../export/index.js';
import { PluginHost, PEXELS_MEDIA_PLUGIN_ID, WIKIMEDIA_MEDIA_PLUGIN_ID } from '../index.js';
import { buildStockContactSheet } from '../builtin/stock-contact-sheet.js';

const signal = new AbortController().signal;
const apiKey = 'synthetic-pexels-secret';
const settings = { [PEXELS_MEDIA_PLUGIN_ID]: { enabled: true, settings: { apiKey } } };
const sheet = { mimeType: 'image/jpeg' as const, data: 'QUJD' };
const cdn = 'https://cdn.example.test/';
const photo = {
  id: 42,
  alt: '桥',
  photographer: '作者 ' + apiKey,
  width: 1920,
  height: 1080,
  src: { original: cdn + 'photo.jpg', medium: cdn + 'small.jpg' },
};
const video = {
  id: 88,
  width: 720,
  height: 1280,
  duration: 12,
  image: cdn + 'poster.jpg',
  user: { name: '采风' },
};
const imageItem = {
  id: 'image:42',
  kind: 'image' as const,
  title: '桥',
  width: 1920,
  height: 1080,
  previewUrl: photo.src.medium,
  author: '作者 [REDACTED]',
  license: 'Pexels License',
};
const videoItem = {
  id: 'video:88',
  kind: 'video',
  title: 'Pexels 视频 #88',
  width: 720,
  height: 1280,
  previewUrl: video.image,
  durationSec: 12,
  author: '采风',
  license: 'Pexels License',
};

afterEach(() => vi.restoreAllMocks());

function imageResponse() {
  return new Response(Buffer.from('test-image'), { headers: { 'content-type': 'image/jpeg' } });
}

function renderFixture() {
  const capture = vi
    .fn<(html: string) => Promise<Buffer>>()
    .mockResolvedValue(Buffer.from('sheet'));
  const render = vi
    .spyOn(raster, 'withRasterizer')
    .mockImplementation(async (_viewport, _signal, run) => run({ capture, dispose: vi.fn() }));
  const encode = vi.spyOn(raster, 'encodeInspectionImage').mockResolvedValue(sheet);
  return { capture, render, encode };
}

function searchTool(fetchImpl: typeof fetch, pluginId = PEXELS_MEDIA_PLUGIN_ID) {
  const host = new PluginHost(settings, fetchImpl);
  const tool = host.listAgentTools().find((entry) => entry.pluginId === pluginId);
  if (!tool) throw new Error('缺少图库工具');
  return tool;
}

it.each([
  ['image', 'landscape', [imageItem]],
  ['video', 'portrait', [videoItem]],
  ['all', 'square', [imageItem, videoItem]],
] as const)('Pexels 仅请求 %s，并将 %s 传给所选接口', async (kind, orientation, items) => {
  const fetchImpl = vi.fn<typeof fetch>(async (url) =>
    Response.json(String(url).includes('/videos/') ? { videos: [video] } : { photos: [photo] }),
  );
  const tool = searchTool(fetchImpl);
  const input = { query: '  河流 & 天空 ', kind, orientation, includeContactSheet: false };
  await expect(tool.invoke(input, { signal })).resolves.toEqual({ items });
  expect(fetchImpl).toHaveBeenCalledTimes(items.length);
  for (const [url, init] of fetchImpl.mock.calls) {
    const parsed = new URL(String(url));
    expect(Object.fromEntries(parsed.searchParams)).toEqual({
      query: '河流 & 天空',
      orientation,
      per_page: '9',
    });
    expect(new Headers(init?.headers).get('authorization')).toBe(apiKey);
  }
});

it('Pexels 默认返回拼图，单图失败保留原编号，缩略图 CDN 不获得鉴权头', async () => {
  const { capture, render, encode } = renderFixture();
  const fetchImpl = vi.fn<typeof fetch>(async (url) => {
    if (String(url) === photo.src.medium) return new Response(null, { status: 404 });
    if (String(url) === video.image) return imageResponse();
    return Response.json(
      String(url).includes('/videos/') ? { videos: [video] } : { photos: [photo] },
    );
  });
  const tool = searchTool(fetchImpl);
  expect(tool.inputSchema.safeParse({ query: '桥', limit: 50 }).success).toBe(true);
  await expect(tool.invoke({ query: '桥' }, { signal })).resolves.toEqual({
    items: [imageItem, videoItem],
    contactSheet: sheet,
  });
  expect(fetchImpl).toHaveBeenCalledTimes(4);
  for (const [url, init] of fetchImpl.mock.calls.slice(2)) {
    expect(String(url)).toMatch(/^https:\/\/cdn\.example\.test/);
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  }
  const html = capture.mock.calls[0]?.[0];
  expect(html).toContain('#2 video:88 · 12s');
  expect(html).toContain('data:image/jpeg;base64,');
  expect(html).not.toMatch(/#1 |cdn\.example|synthetic-pexels/);
  expect(render.mock.calls[0]?.[0]).toMatchObject({ widthPx: 1280, heightPx: 720 });
  expect(encode).toHaveBeenCalledWith(Buffer.from('sheet'), 1280);
});

it('拼图最多九张且并发不超过四张，长响应流和超限声明均不会进入离屏页', async () => {
  const { capture } = renderFixture();
  const items = Array.from({ length: 12 }, (_, index) => ({
    ...imageItem,
    id: 'image:' + index,
    previewUrl: cdn + index,
  }));
  let active = 0,
    peak = 0;
  const fetchImpl = vi.fn<typeof fetch>(async (url) => {
    peak = Math.max(peak, ++active);
    await new Promise<void>((resolve) => setImmediate(resolve));
    active--;
    if (String(url) === cdn + '0')
      return new Response(Buffer.alloc(2 * 1024 * 1024 + 1), {
        headers: { 'content-type': 'image/png' },
      });
    if (String(url) === cdn + '1')
      return new Response('short', {
        headers: { 'content-type': 'image/png', 'content-length': '3000000' },
      });
    return imageResponse();
  });
  await expect(buildStockContactSheet(items, fetchImpl, signal)).resolves.toEqual(sheet);
  expect(peak).toBe(4);
  expect(fetchImpl).toHaveBeenCalledTimes(9);
  const html = capture.mock.calls[0]?.[0];
  expect(html?.match(/<image /g)).toHaveLength(7);
  expect(html).toContain('#3 image:2 · 1920×1080');
  expect(html).toContain('#9 image:8');
  expect(html).not.toMatch(/#1 |#2 |#10 /);
});

it('不访问带凭据或非 HTTP 预览，拒绝非位图，离屏不可用时降级，外部取消继续抛出', async () => {
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } }))
    .mockResolvedValueOnce(imageResponse());
  const bad = ['file:///etc/hosts', 'https://key@cdn.example.test/x', cdn + 'svg'].map(
    (previewUrl) => ({ ...imageItem, previewUrl }),
  );
  await expect(buildStockContactSheet(bad, fetchImpl, signal)).resolves.toBeUndefined();
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  vi.spyOn(raster, 'withRasterizer').mockRejectedValue(new Error('无离屏窗口'));
  await expect(buildStockContactSheet([imageItem], fetchImpl, signal)).resolves.toBeUndefined();
  const controller = new AbortController();
  fetchImpl.mockImplementationOnce(async () => {
    controller.abort(new Error('取消搜索'));
    return imageResponse();
  });
  await expect(buildStockContactSheet([imageItem], fetchImpl, controller.signal)).rejects.toThrow(
    '取消搜索',
  );
});

it('单张预览即使不响应取消，也会在 5 秒截止时跳过并继续处理其余候选', async () => {
  const { capture } = renderFixture();
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal);
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockImplementationOnce(() => new Promise<Response>(() => {}))
    .mockResolvedValueOnce(imageResponse());
  const result = buildStockContactSheet([imageItem, imageItem], fetchImpl, signal);
  expect(timeout).toHaveBeenCalledWith(5000);
  deadline.abort();
  await expect(result).resolves.toEqual(sheet);
  expect(capture.mock.calls[0]?.[0]).toContain('#2 image:42');
  expect(capture.mock.calls[0]?.[0]).not.toContain('#1 image:42');
});

it('整板解码失败后排除损坏的位图，重绘仍沿用原始编号', async () => {
  const { capture, render } = renderFixture();
  const callPage = vi.fn().mockRejectedValueOnce(new Error('解码失败')).mockResolvedValueOnce({});
  capture.mockRejectedValueOnce(new Error('整板解码失败'));
  render.mockImplementationOnce(async (_viewport, _signal, run) =>
    run({ capture, callPage, dispose: vi.fn() }),
  );
  const fetchImpl = vi.fn<typeof fetch>(async () => imageResponse());
  await expect(buildStockContactSheet([imageItem, imageItem], fetchImpl, signal)).resolves.toEqual(
    sheet,
  );
  expect(capture).toHaveBeenCalledTimes(2);
  expect(capture.mock.calls[1]?.[0]).toContain('#2 image:42');
  expect(capture.mock.calls[1]?.[0]).not.toContain('#1 image:42');
});

it('Wikimedia 也使用带页面标识的视觉拼图，预览请求带应用标识且无密钥', async () => {
  const { capture } = renderFixture();
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        query: {
          pages: {
            42: {
              pageid: 42,
              title: 'File:Photo.jpg',
              imageinfo: [
                {
                  width: 900,
                  height: 600,
                  mime: 'image/jpeg',
                  url: photo.src.original,
                  thumburl: photo.src.medium,
                },
              ],
            },
          },
        },
      }),
    )
    .mockResolvedValueOnce(imageResponse());
  const tool = searchTool(fetchImpl, WIKIMEDIA_MEDIA_PLUGIN_ID);
  await expect(tool.invoke({ query: '人像' }, { signal })).resolves.toMatchObject({
    contactSheet: sheet,
  });
  expect(capture.mock.calls[0]?.[0]).toContain('#1 page:42 · 900×600');
  const [url, init] = fetchImpl.mock.calls[1] ?? [];
  expect(url).toBe(photo.src.medium);
  expect(new Headers(init?.headers).get('user-agent')).toContain('Linetest/');
  expect(new Headers(init?.headers).has('authorization')).toBe(false);
});
