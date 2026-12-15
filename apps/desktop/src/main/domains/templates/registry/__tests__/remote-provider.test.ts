import { expect, it, vi } from 'vitest';
import { BUILTIN_STYLE_KITS } from '@linetest/contracts';
import {
  BUILTIN_DIRECTOR_BLUEPRINTS,
  BUILTIN_HTML_COMPONENTS,
  RemoteJsonTemplateCatalogProvider,
  TemplateRegistry,
} from '../../index.js';

const manifestUrl = 'https://templates.example.org/catalog.json';
const empty = { components: [], styleKits: [], blueprints: [] };

it.each([
  'http://example.org',
  'file:///tmp/pack.json',
  'https://127.0.0.1/',
  'https://localhost',
  'https://localhost./',
  'https://[::1]',
  'https://[::ffff:127.0.0.1]',
  'https://[fd00::1]',
  'https://127.1',
  'https://2130706433',
  'https://10.0.0.1',
  'https://172.31.1.2',
  'https://192.168.0.4',
  'https://169.254.169.254',
  'https://192.0.0.1',
  'https://192.0.2.10',
  'https://198.18.0.1',
  'https://198.51.100.5',
  'https://203.0.113.9',
  'https://intranet.corp/catalog.json',
  'https://router.home.arpa/catalog.json',
  'https://user@example.org/',
])('远端不能指向本机或私有地址 %s', (url) => {
  expect(() => new RemoteJsonTemplateCatalogProvider({ manifestUrl: url })).toThrow();
});

it('只请求一次清单，剥离内置身份、缩略图，过滤含本地路径或执行入口的条目', async () => {
  const warn = vi.fn();
  const component = {
    ...BUILTIN_HTML_COMPONENTS[0],
    id: 'remote_card',
    source: 'user',
    thumbnailDataUrl: 'not-trusted',
    legacySceneTemplateId: 'overlay_keyword_pop',
  };
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({
      components: [
        component,
        { ...component, id: 'evil', defaultProps: { nested: { path: '/Users/secret/key' } } },
        { ...component, id: 'code', sourceFile: 'entry.js' },
      ],
      styleKits: [BUILTIN_STYLE_KITS[0]],
      blueprints: [BUILTIN_DIRECTOR_BLUEPRINTS[0]],
    }),
  );
  const provider = new RemoteJsonTemplateCatalogProvider({ manifestUrl, fetch, warn });
  const registry = new TemplateRegistry({ providers: [provider] });
  const { components, styleKits, blueprints } = await registry.refresh();
  expect(components).toHaveLength(1);
  expect(components[0]).toMatchObject({ id: 'remote_card', source: 'remote' });
  expect(components[0]).not.toHaveProperty('legacySceneTemplateId');
  expect(components[0]).not.toHaveProperty('thumbnailDataUrl');
  expect(styleKits[0]?.source).toBe('remote');
  expect(blueprints[0]?.source).toBe('remote');
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    manifestUrl,
    expect.objectContaining({ redirect: 'error', signal: expect.any(AbortSignal) }),
  );
  expect(warn).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(warn.mock.calls)).not.toContain('secret');
  expect(() => registry.materializeComponent({ templateId: 'remote_card' })).toThrow();
});

it('流式读取即使没有长度头也按字节数中止', async () => {
  const cancel = vi.fn();
  const warn = vi.fn();
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.from('中文'));
      controller.enqueue(Buffer.alloc(10));
    },
    cancel,
  });
  const provider = new RemoteJsonTemplateCatalogProvider({
    manifestUrl,
    warn,
    maxBytes: 5,
    fetch: async () => new Response(body),
  });
  expect(await provider.listTemplates()).toEqual(empty);
  expect(warn).toHaveBeenCalledOnce();
  expect(cancel).toHaveBeenCalledOnce();
});

it('网络异常、恶意重定向、非法编码和严格清单校验失败不影响本地目录', async () => {
  const warn = vi.fn();
  for (const fetch of [
    async () => {
      throw new Error('confidential');
    },
    async () => Response.redirect('https://127.0.0.1/', 302),
    async () => new Response(Uint8Array.of(255)),
    async () => Response.json({ ...empty, entry: 'run.js' }),
  ]) {
    const provider = new RemoteJsonTemplateCatalogProvider({ manifestUrl, warn, fetch });
    expect(await provider.listTemplates()).toEqual(empty);
  }
  expect(warn).toHaveBeenCalledTimes(4);
  expect(JSON.stringify(warn.mock.calls)).not.toContain('confidential');
});

it('请求或响应流无进展时按限时降级并释放读取器', async () => {
  const cancel = vi.fn();
  const warn = vi.fn();
  const stream = new ReadableStream({ cancel });
  for (const fetch of [() => new Promise<Response>(() => {}), async () => new Response(stream)]) {
    const provider = new RemoteJsonTemplateCatalogProvider({
      manifestUrl,
      warn,
      fetch,
      timeoutMs: 20,
    });
    expect(await provider.listTemplates()).toEqual(empty);
  }
  expect(cancel).toHaveBeenCalledOnce();
  expect(stream.locked).toBe(false);
});

it('DNS 预解析若返回内网或保留 IP 则在建连前拒绝并降级为空目录', async () => {
  const warn = vi.fn();
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(empty));
  const provider = new RemoteJsonTemplateCatalogProvider({
    manifestUrl: 'https://127.0.0.1.nip.io/catalog.json',
    warn,
    fetch,
    resolve: async () => [{ address: '127.0.0.1', family: 4 }],
  });
  expect(await provider.listTemplates()).toEqual(empty);
  expect(fetch).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledOnce();
});
