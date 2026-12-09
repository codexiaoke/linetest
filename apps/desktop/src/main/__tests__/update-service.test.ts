import { DesktopUpdatePrefsSchema } from '@linetest/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { UpdateService, compareSemver } from '../update-service.js';

const NOW = '2026-12-09T00:00:00.000Z';
const STABLE = DesktopUpdatePrefsSchema.parse({});
const FEED = 'https://downloads.example.com/linetest';
const GENERIC = { ...STABLE, feedUrl: FEED };
const RELEASES = 'https://api.github.com/repos/codexiaoke/linetest/releases?per_page=10';
const RELEASE_PAGE = 'https://github.com/codexiaoke/linetest/releases/tag/v0.2.0';
const MANIFEST = [
  'version: 0.2.0',
  'path: Linetest-arm64.dmg',
  "releaseDate: '2026-12-08T08:00:00.000Z'",
  'releaseNotes: |-',
  '  新增发布检查',
  '',
  '  支持测试版渠道',
].join('\n');

function service(fetch: typeof globalThis.fetch, currentVersion = '0.1.0') {
  return new UpdateService({ currentVersion, fetch, now: () => new Date(NOW) });
}

function release(tag: string, extra: Record<string, unknown> = {}) {
  return {
    tag_name: tag,
    draft: false,
    prerelease: false,
    published_at: NOW,
    body: '更新说明',
    html_url: RELEASE_PAGE,
    assets: [],
    ...extra,
  };
}

function dmg(name: string) {
  return { name, browser_download_url: `https://downloads.example.com/${name}` };
}

afterEach(() => vi.restoreAllMocks());

it('按 SemVer 比较核心、测试标识符和构建元数据', () => {
  const versions = [
    '0.1.0',
    '0.2.0-alpha',
    '0.2.0-alpha.1',
    '0.2.0-beta.2',
    '0.2.0-beta.10',
    '0.2.0-beta.a',
    '0.2.0',
    '0.10.0',
  ];
  for (const [index, left] of versions.entries()) {
    for (const [other, right] of versions.entries()) {
      expect(compareSemver(left, right)).toBe(Math.sign(index - other));
    }
  }
  expect(compareSemver('v0.2.0+arm64.001', '0.2.0+intel')).toBe(0);
  expect(compareSemver('9007199254740992.0.0', '9007199254740993.0.0')).toBe(-1);
});

it.each(['0.1', '01.2.3', '0.1.0-beta.01', '0.1.0+', '0.1.0\n', '0.1.0-测试'])(
  '拒绝非法版本 %j',
  (version) => expect(() => compareSemver(version, '0.1.0')).toThrow('版本号格式无效'),
);

it('GitHub 稳定渠道按版本选取，过滤草稿、预发布标志和预发布尾缀，优先 arm64 DMG', async () => {
  const arm = dmg('Linetest-arm64.DMG');
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(
      Response.json([
        release('9.0.0', { draft: true }),
        release('0.3.0', { prerelease: true }),
        release('0.2.0-beta.2'),
        release('v0.2.0', { assets: [dmg('Linetest-x64.dmg'), arm] }),
        release('0.1.2'),
        release('nightly'),
      ]),
    );
  expect(await service(fetch).checkForUpdates(STABLE)).toEqual({
    status: 'available',
    checkedAt: NOW,
    source: 'github',
    latestVersion: '0.2.0',
    publishedAt: NOW,
    releaseNotes: '更新说明',
    downloadUrl: arm.browser_download_url,
    releasePageUrl: RELEASE_PAGE,
    canAutoInstall: false,
  });
  expect(fetch).toHaveBeenCalledWith(
    RELEASES,
    expect.objectContaining({
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Linetest/0.1.0' },
      signal: expect.any(AbortSignal),
    }),
  );
});

it('GitHub 测试渠道按语义版本取最新测试版，并回退任意合法 DMG 或发布页', async () => {
  const x64 = dmg('Linetest-x64.dmg');
  const unsafe = {
    name: 'Linetest-arm64.dmg',
    browser_download_url: 'http://downloads.test/mac.dmg',
  };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      Response.json([
        release('0.2.0-beta.2', { prerelease: true }),
        release('0.1.9'),
        release('v0.2.0-beta.10', { prerelease: true, assets: [unsafe, x64] }),
      ]),
    )
    .mockResolvedValueOnce(Response.json([release('v0.2.0', { assets: [unsafe] })]));
  const updater = service(fetch);
  expect(await updater.checkForUpdates({ ...STABLE, channel: 'beta' })).toMatchObject({
    status: 'available',
    latestVersion: '0.2.0-beta.10',
    downloadUrl: x64.browser_download_url,
  });
  expect(await updater.checkForUpdates(STABLE)).toMatchObject({
    status: 'available',
    downloadUrl: RELEASE_PAGE,
  });
});

it('比较等于和低于当前版本时，返回已是最新版', async () => {
  for (const current of ['0.2.0+arm64', '0.2.1']) {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(Response.json([release('0.2.0')]));
    expect(await service(fetch, current).checkForUpdates(STABLE)).toEqual({
      status: 'up_to_date',
      checkedAt: NOW,
      source: 'github',
      latestVersion: '0.2.0',
    });
  }
});

it('读取通用更新清单，按源目录拼接相对路径并保留发布信息', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(MANIFEST));
  expect(await service(fetch).checkForUpdates(GENERIC)).toEqual({
    status: 'available',
    source: 'generic',
    checkedAt: NOW,
    latestVersion: '0.2.0',
    downloadUrl: `${FEED}/Linetest-arm64.dmg`,
    publishedAt: '2026-12-08T08:00:00.000Z',
    releaseNotes: '新增发布检查\n\n支持测试版渠道',
    canAutoInstall: false,
  });
  expect(fetch).toHaveBeenCalledWith(`${FEED}/latest-mac.yml`, expect.anything());
});

it('接受同源绝对下载地址并还原折叠的发布说明', async () => {
  const downloadUrl = 'https://downloads.example.com/binaries/mac.dmg';
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(
      new Response(
        [
          'version: 0.2.0',
          'path: ' + downloadUrl,
          'releaseNotes: >- # 发布摘要',
          '  first',
          '  line',
          '',
          '  next paragraph',
          '',
        ].join('\n'),
      ),
    );
  expect(await service(fetch).checkForUpdates(GENERIC)).toMatchObject({
    status: 'available',
    downloadUrl,
    releaseNotes: 'first line\nnext paragraph',
  });
});

it('单行说明保留内部空白并去掉行尾注释', async () => {
  const releaseNotes = '第一部分' + ' '.repeat(64 * 1024) + '第二部分';
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(
      new Response(`version: 0.2.0\npath: mac.dmg\nreleaseNotes: ${releaseNotes} # 注释`),
    );
  const result = await service(fetch).checkForUpdates(GENERIC);
  expect(result.status).toBe('available');
  if (result.status === 'available') expect(result.releaseNotes === releaseNotes).toBe(true);
});

it('优先读取 beta-mac.yml，404 时回退 latest-mac.yml 并接受 files[].url', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      new Response('version: 0.2.0-beta.1\nfiles:\n- url: beta.dmg\n  size: 1024\n'),
    )
    .mockResolvedValueOnce(new Response('missing', { status: 404 }))
    .mockResolvedValueOnce(
      new Response(
        "version: '0.2.0' # stable\nfiles:\n  - url: 'mac/Linetest arm64.dmg'\n    sha512: example\n    size: 1024\n",
      ),
    );
  const prefs = { ...GENERIC, channel: 'beta' } as const;
  const updater = service(fetch);
  expect(await updater.checkForUpdates(prefs)).toMatchObject({
    status: 'available',
    latestVersion: '0.2.0-beta.1',
    downloadUrl: `${FEED}/beta.dmg`,
  });
  expect(await updater.checkForUpdates(prefs)).toMatchObject({
    status: 'available',
    latestVersion: '0.2.0',
    downloadUrl: `${FEED}/mac/Linetest%20arm64.dmg`,
  });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    `${FEED}/beta-mac.yml`,
    `${FEED}/beta-mac.yml`,
    `${FEED}/latest-mac.yml`,
  ]);
});

it.each(['http://downloads.example.com/update', 'https://user:secret@downloads.example.com/'])(
  '拒绝不安全的更新源 %s',
  async (feedUrl) => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    expect(await service(fetch).checkForUpdates({ ...GENERIC, feedUrl })).toMatchObject({
      status: 'error',
      checkedAt: NOW,
      message: '请使用不含账号或密码的 HTTPS 更新源',
    });
    expect(fetch).not.toHaveBeenCalled();
  },
);

it.each([
  'http://downloads.example.com/mac.dmg',
  'https://user:secret@downloads.example.com/mac.dmg',
  '//elsewhere.example.com/mac.dmg',
  'https://elsewhere.example.com/mac.dmg',
  'https:/downloads.example.com/mac.dmg',
])('拒绝不安全的通用下载地址 %s', async (path) => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(new Response(`version: 0.2.0\npath: '${path}'\n`));
  expect(await service(fetch).checkForUpdates(GENERIC)).toEqual({
    status: 'error',
    checkedAt: NOW,
    message: '未找到有效的 HTTPS 下载地址',
  });
});

it('拒绝 GitHub 安装包和发布页中的不安全地址', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
    Response.json([
      release('v0.2.0', {
        html_url: 'http://github.com/releases',
        assets: [
          { name: 'mac.dmg', browser_download_url: 'https://user:secret@github.com/mac.dmg' },
        ],
      }),
    ]),
  );
  expect(await service(fetch).checkForUpdates(STABLE)).toMatchObject({
    status: 'error',
    message: '未找到有效的 HTTPS 下载地址',
  });
});

it('HTTP、JSON、YAML 和网络错误返回简洁的失败状态', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response('secret', { status: 503 }))
    .mockResolvedValueOnce(new Response('{bad JSON}'))
    .mockResolvedValueOnce(new Response('version: 0.2.0\nversion: 1.0.0\npath: mac.dmg'))
    .mockRejectedValueOnce(new Error('Bearer secret'));
  const updater = service(fetch);
  expect(await updater.checkForUpdates({ ...GENERIC, channel: 'beta' })).toMatchObject({
    status: 'error',
    message: '更新源请求失败（HTTP 503）',
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  for (const prefs of [STABLE, GENERIC, STABLE]) {
    expect(await updater.checkForUpdates(prefs)).toEqual({
      status: 'error',
      checkedAt: NOW,
      message: '无法读取更新源或更新清单格式无效',
    });
  }
});

it('读取流时执行 2 MiB 限制，不依赖 Content-Length', async () => {
  const cancel = vi.fn();
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(2 * 1024 * 1024));
        controller.enqueue(new Uint8Array(1));
      },
      cancel,
    }),
  );
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response);
  expect(await service(fetch).checkForUpdates(STABLE)).toMatchObject({
    status: 'error',
    message: '更新清单超过 2 MiB',
  });
  expect(cancel).toHaveBeenCalledOnce();
});

it('超时与外部取消得到对应错误状态', async () => {
  const timeout = new AbortController();
  const createTimeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        const signal = init?.signal;
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
  );
  const updater = service(fetch);
  const timed = updater.checkForUpdates(STABLE);
  expect(createTimeout).toHaveBeenCalledWith(15_000);
  timeout.abort(new DOMException('test', 'TimeoutError'));
  expect(await timed).toMatchObject({ status: 'error', message: '检查更新超时' });

  createTimeout.mockRestore();
  const caller = new AbortController();
  const cancelled = updater.checkForUpdates(STABLE, caller.signal);
  caller.abort();
  expect(await cancelled).toMatchObject({ status: 'error', message: '检查更新已取消' });
});

it('复用同次检查，渠道变更时取消旧请求', async () => {
  let finishOld: ((response: Response) => void) | undefined;
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementationOnce(() => new Promise((resolve) => (finishOld = resolve)))
    .mockResolvedValueOnce(Response.json([release('0.3.0-beta.1')]));
  const updater = service(fetch);
  const first = updater.checkForUpdates(STABLE);
  expect(updater.checkForUpdates(STABLE)).toBe(first);
  expect(fetch).toHaveBeenCalledOnce();
  const newest = updater.checkForUpdates({ ...STABLE, channel: 'beta' });
  expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  expect(await newest).toMatchObject({ status: 'available', latestVersion: '0.3.0-beta.1' });
  finishOld?.(Response.json([release('0.2.0')]));
  expect(await first).toMatchObject({ status: 'error', message: '检查更新已取消' });
  expect(fetch).toHaveBeenCalledTimes(2);
});
