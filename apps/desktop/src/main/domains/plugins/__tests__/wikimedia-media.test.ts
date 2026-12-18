import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { AppConfigStore } from '../../../infra/config/config-store.js';
import { WorkbenchHostController } from '../../../workbench/workbench-controller.js';
import { PluginHost, WIKIMEDIA_MEDIA_PLUGIN_ID as pluginId } from '../index.js';

const signal = new AbortController().signal;
const searchName = 'search_wikimedia_media';
const base = 'https://upload.wikimedia.org/wikipedia/commons/';
const pageUrl = 'https://commons.wikimedia.org/wiki/File:Mountain.jpg';

function page(pageid: number, width: number, height: number, mime = 'image/jpeg') {
  return {
    pageid,
    index: 10 - pageid,
    ns: 6,
    title: 'File:Mountain.jpg',
    imageinfo: [
      {
        width,
        height,
        mime,
        url: base + pageid + '.jpg',
        thumburl: base + 'thumb/' + pageid + '.jpg',
        descriptionurl: pageUrl,
        extmetadata: {
          Artist: { value: '<a href="https://example.test/">A &amp; B</a>\n <span>摄影</span>' },
          LicenseShortName: { value: pageid === 2 ? 'Public domain' : 'CC BY-SA 4.0' },
          ImageDescription: { value: '<p>山峰</p> <br/> 冬季' },
        },
      },
    ],
  };
}

function response(...pages: ReturnType<typeof page>[]) {
  return Response.json({
    query: { pages: Object.fromEntries(pages.map((entry) => [entry.pageid, entry])) },
  });
}

function toolFor(host: PluginHost) {
  const tool = host.listAgentTools().find((t) => t.name === searchName);
  if (!tool) throw new Error('未注册 Wikimedia 工具');
  return tool;
}

it('工作台首次启动免密钥可用，关闭后配置持久化、旧工具及下载均停用，重新启用后可释放', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lt-wikimedia-'));
  const config = new AppConfigStore(root);
  const pluginFetch = vi.fn<typeof fetch>();
  const workbench = new WorkbenchHostController({ config, pluginFetch });
  const summary = () => workbench.getSnapshot().plugins.find((p) => p.id === pluginId);
  const toggle = (enabled: boolean) =>
    workbench.dispatch({ type: 'configure_plugin', pluginId, enabled, settings: {} });
  try {
    expect(summary()).toMatchObject({
      enabled: true,
      configured: true,
      hasSecret: false,
      publicSettings: {},
      tools: [searchName],
    });
    const old = toolFor(workbench.pluginHost);
    await toggle(false);
    expect(summary()).toMatchObject({ enabled: false, configured: true, tools: [] });
    await expect(old.invoke({ query: '月球' }, { signal })).rejects.toThrow('停用');
    const restarted = new PluginHost(config.read().plugins, pluginFetch);
    await expect(restarted.fetchMedia(pluginId, 'page:1', signal)).rejects.toThrow('未启用');
    await expect(restarted.searchMedia(pluginId, '月球', signal)).rejects.toThrow('未启用');
    await toggle(true);
    expect(summary()?.tools).toEqual([searchName]);
    restarted.reload(config.read().plugins);
    const enabled = toolFor(restarted);
    restarted.dispose();
    await expect(enabled.invoke({ query: '月球' }, { signal })).rejects.toThrow('停用');
    await expect(restarted.fetchMedia(pluginId, 'page:1', signal)).rejects.toThrow('未启用');
    expect(pluginFetch).not.toHaveBeenCalled();
  } finally {
    await workbench.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('通过文件命名空间查询，按检索序号返回干净的作者、许可、简介与出处，过滤非位图', async () => {
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      response(
        page(1, 1200, 600),
        page(2, 700, 1100, 'image/png'),
        page(3, 1000, 1000, 'image/webp'),
        page(4, 1200, 600, 'application/pdf'),
        page(5, 1200, 600, 'image/svg+xml'),
        page(6, 1200, 600, 'image/tiff'),
        page(7, 1200, 600, 'video/mp4'),
      ),
    );
  const tool = toolFor(new PluginHost({}, fetchImpl));
  const result = await tool.invoke(
    { query: '  中国 & 山峰 ', includeContactSheet: false },
    { signal },
  );
  expect(result).toMatchObject({
    items: [
      { id: 'page:3', kind: 'image', license: 'CC BY-SA 4.0' },
      { id: 'page:2', license: 'Public domain' },
      {
        id: 'page:1',
        title: 'Mountain.jpg',
        width: 1200,
        height: 600,
        author: 'A & B 摄影',
        license: 'CC BY-SA 4.0',
        description: '山峰 冬季',
        previewUrl: base + 'thumb/1.jpg',
        pageUrl,
      },
    ],
  });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  const [input, init] = fetchImpl.mock.calls[0] ?? [];
  const url = new URL(String(input));
  expect(url.origin + url.pathname).toBe('https://commons.wikimedia.org/w/api.php');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    action: 'query',
    format: 'json',
    origin: '*',
    generator: 'search',
    gsrnamespace: '6',
    gsrsearch: '中国 & 山峰',
    gsrlimit: '9',
    prop: 'imageinfo',
    iiprop: 'url|size|mime|extmetadata',
    iiurlwidth: '640',
  });
  expect(new Headers(init?.headers).get('user-agent')).toMatch(/Linetest\/.*https:\/\//);
  expect(new Headers(init?.headers).has('authorization')).toBe(false);
  await expect(tool.invoke({ query: '测试', limit: 21 }, { signal })).rejects.toThrow();
});

it.each([
  ['landscape', ['page:1']],
  ['portrait', ['page:2']],
  ['square', ['page:4', 'page:3']],
] as const)('用实际宽高筛选 %s，边界 1.05 归为正方形', async (orientation, ids) => {
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      response(page(1, 106, 100), page(2, 100, 106), page(3, 105, 100), page(4, 100, 105)),
    );
  const tool = toolFor(new PluginHost({}, fetchImpl));
  const result = await tool.invoke(
    { query: '山', orientation, limit: 4, includeContactSheet: false },
    { signal },
  );
  expect(result).toMatchObject({ items: ids.map((id) => ({ id })) });
});

it('按页号重查下载，普通图取原件，大图取 2048 预览，且不信任路径或不匹配的回包', async () => {
  const bytes = Buffer.from('synthetic jpg');
  const jpeg = () => new Response(bytes, { headers: { 'content-type': 'image/jpeg' } });
  const fetchImpl = vi.fn<typeof fetch>();
  const host = new PluginHost({}, fetchImpl);
  const read = (id: string) => host.fetchMedia(pluginId, id, signal);
  for (const id of ['../x', 'page:0', 'page:01', 'page:12&origin=*', 'page:99999999999999999999'])
    await expect(read(id)).rejects.toThrow('素材标识');
  expect(fetchImpl).not.toHaveBeenCalled();
  fetchImpl
    .mockResolvedValueOnce(response(page(1, 600, 800)))
    .mockResolvedValueOnce(jpeg())
    .mockResolvedValueOnce(response(page(2, 6900, 4600)))
    .mockResolvedValueOnce(jpeg())
    .mockResolvedValueOnce(response(page(2, 600, 800)))
    .mockResolvedValueOnce(response(page(1, 600, 800, 'image/svg+xml')))
    .mockResolvedValueOnce(response(page(1, 600, 800)))
    .mockResolvedValueOnce(
      new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } }),
    );
  await expect(read('page:1')).resolves.toEqual({
    kind: 'image',
    filename: 'wikimedia-1.jpg',
    bytes,
  });
  await expect(read('page:2')).resolves.toMatchObject({
    kind: 'image',
    filename: 'wikimedia-2.jpg',
  });
  const url = new URL(String(fetchImpl.mock.calls[0]?.[0]));
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    pageids: '1',
    iiurlwidth: '2048',
    prop: 'imageinfo',
  });
  expect(url.searchParams.has('generator')).toBe(false);
  expect(fetchImpl.mock.calls[1]?.[0]).toBe(base + '1.jpg');
  expect(fetchImpl.mock.calls[3]?.[0]).toBe(base + 'thumb/2.jpg');
  await expect(read('page:1')).rejects.toThrow('位图');
  await expect(read('page:1')).rejects.toThrow('位图');
  await expect(read('page:1')).rejects.toThrow('格式');
  expect(fetchImpl).toHaveBeenCalledTimes(8);
});
