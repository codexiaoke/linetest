import { once } from 'node:events';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { VideoToolSchemas, type AppUpdateState } from '@linetest/contracts';
import { z } from 'zod';
import { AppConfigStore } from '../config-store.js';
import { getEditingGuide } from '../editing-guide.js';
import { UpdateService } from '../update-service.js';
import { WorkbenchHostController } from '../workbench-controller.js';

let root: string;
let config: AppConfigStore;
let host: WorkbenchHostController | undefined;
const downloadUrl = 'https://downloads.example.test/releases/Linetest-arm64.dmg';

beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), 'lt-lifecycle-'));
  config = new AppConfigStore(join(root, 'config'));
});

afterEach(async () => {
  try {
    await host?.close();
  } finally {
    host = undefined;
    rmSync(root, { recursive: true, force: true });
  }
});

it('手动检查按保存的偏好读取 GitHub Releases 和 R2 通用更新源，并广播状态', async () => {
  const updateFetch = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json([
        {
          tag_name: 'v0.2.0',
          draft: false,
          prerelease: false,
          assets: [{ name: 'Linetest-arm64.dmg', browser_download_url: downloadUrl }],
        },
      ]),
    )
    .mockResolvedValueOnce(new Response('version: 0.3.0-beta.1\npath: Linetest-beta.zip\n'));
  const openExternalUrl = vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined);
  host = new WorkbenchHostController({ config, appVersion: '0.1.9', updateFetch, openExternalUrl });
  const states: AppUpdateState[] = [];
  host.subscribe(({ updateState }) => states.push(updateState));
  expect(host.getSnapshot()).toMatchObject({
    appVersion: '0.1.9',
    updateState: { status: 'idle' },
  });
  await expect(host.dispatch({ type: 'open_update_download' })).rejects.toThrow('没有可用');
  expect(updateFetch).not.toHaveBeenCalled();

  await host.dispatch({ type: 'check_for_updates' });
  expect(states).toMatchObject([
    { status: 'checking', checkedAt: expect.any(String) },
    { status: 'available', source: 'github', latestVersion: '0.2.0', downloadUrl },
  ]);
  expect(updateFetch).toHaveBeenCalledExactlyOnceWith(
    'https://api.github.com/repos/codexiaoke/linetest/releases?per_page=10',
    expect.objectContaining({
      headers: expect.objectContaining({ 'User-Agent': 'Linetest/0.1.9' }),
    }),
  );
  await host.dispatch({ type: 'open_update_download' });
  expect(openExternalUrl).toHaveBeenCalledExactlyOnceWith(downloadUrl);

  for (const url of [
    'http://downloads.example.test/linetest.dmg',
    'file:///tmp/linetest.dmg',
    'https://user:password@downloads.example.test/linetest.dmg',
  ])
    await expect(host.dispatch({ type: 'open_update_download', url })).rejects.toThrow('HTTPS');
  expect(openExternalUrl).toHaveBeenCalledOnce();
  const explicitUrl = 'https://downloads.example.test/latest';
  await host.dispatch({ type: 'open_update_download', url: explicitUrl });
  expect(openExternalUrl).toHaveBeenLastCalledWith(explicitUrl);

  const feedUrl = 'https://linetest.r2.example.test/desktop';
  const desktopPrefs = {
    ...host.getSnapshot().desktopPrefs,
    updates: { autoCheck: false, channel: 'beta', feedUrl },
  } as const;
  await host.dispatch({ type: 'set_desktop_prefs', desktopPrefs });
  expect(new AppConfigStore(config.configDir).read().desktopPrefs).toEqual(desktopPrefs);
  await host.dispatch({ type: 'check_for_updates' });
  expect(updateFetch).toHaveBeenLastCalledWith(
    feedUrl + '/beta-mac.yml',
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(states.slice(-2)).toMatchObject([
    { status: 'checking' },
    {
      status: 'available',
      source: 'generic',
      latestVersion: '0.3.0-beta.1',
      downloadUrl: feedUrl + '/Linetest-beta.zip',
    },
  ]);
});

it('无系统浏览器打开器时明确拒绝合法链接，关闭自动检查偏好时不读取更新源', async () => {
  const preferences = config.read();
  preferences.desktopPrefs.updates.autoCheck = false;
  config.write(preferences);
  const updateFetch = vi.fn<typeof fetch>();
  host = new WorkbenchHostController({ config, updateFetch, enableAutoUpdateCheck: true });
  await expect(host.dispatch({ type: 'open_update_download', url: downloadUrl })).rejects.toThrow(
    '未配置系统浏览器打开器',
  );
  expect(host.getSnapshot().updateState).toEqual({ status: 'idle' });
  expect(updateFetch).not.toHaveBeenCalled();
});

it('启动更新异步运行，服务异常进入错误快照', async () => {
  const updateService = new UpdateService({
    currentVersion: '0.1.0',
    fetch: vi.fn<typeof fetch>(),
  });
  const check = vi.spyOn(updateService, 'checkForUpdates').mockRejectedValue(new Error('合成异常'));
  const states: AppUpdateState[] = [];
  host = new WorkbenchHostController({ config, enableAutoUpdateCheck: true, updateService });
  host.subscribe(({ updateState }) => states.push(updateState));
  expect(host.getSnapshot().updateState).toEqual({ status: 'idle' });
  await vi.waitFor(() =>
    expect(states).toMatchObject([
      { status: 'checking' },
      { status: 'error', message: '检查更新失败' },
    ]),
  );
  expect(check).toHaveBeenCalledExactlyOnceWith(
    config.read().desktopPrefs.updates,
    expect.any(AbortSignal),
  );
});

it('退出时取消在途的启动检查', async () => {
  const updateFetch = vi.fn<typeof fetch>(
    (_url, options) =>
      new Promise((_resolve, reject) => {
        const signal = options?.signal;
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
  );
  const controller = new WorkbenchHostController({
    config,
    updateFetch,
    enableAutoUpdateCheck: true,
  });
  host = controller;
  await vi.waitFor(() => expect(updateFetch).toHaveBeenCalledOnce());
  const signal = updateFetch.mock.calls[0]?.[1]?.signal;
  expect(signal?.aborted).toBe(false);
  await controller.close();
  expect(signal?.aborted).toBe(true);
  await vi.waitFor(() =>
    expect(controller.getSnapshot().updateState).toMatchObject({
      status: 'error',
      message: '检查更新已取消',
    }),
  );
  host = undefined;
});

const bridgeEnv = z.object({ LINETEST_SOCKET: z.string(), LINETEST_TOKEN: z.string() });
const guideReply = z.object({ ready: z.boolean().optional(), output: z.unknown().optional() });

it('启动加载隔离目录，重载立即更新活跃工具桥与下一会话首轮引导', async () => {
  const directory = join(root, 'work');
  const skillsDir = join(config.configDir, 'skills', 'linetest-video-director');
  const script = join(root, 'agent.mjs');
  const endpoint = join(root, 'bridge.json');
  const prompts = join(root, 'prompts.jsonl');
  writeFileSync(
    script,
    `
    import { appendFileSync, writeFileSync } from 'node:fs';
    import { Readable, Writable } from 'node:stream';
    import { agent, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(import.meta.resolve('@agentclientprotocol/sdk'))};
    const connection = agent()
      .onRequest('initialize', () => ({ protocolVersion: PROTOCOL_VERSION }))
      .onRequest('session/new', ({ params }) => {
        const env = Object.fromEntries(params.mcpServers[0].env.map(({ name, value }) => [name, value]));
        writeFileSync(${JSON.stringify(endpoint)}, JSON.stringify(env));
        return { sessionId: 'skills-test' };
      })
      .onRequest('session/prompt', ({ params }) => {
        const text = params.prompt.filter((block) => block.type === 'text').map((block) => block.text);
        appendFileSync(${JSON.stringify(prompts)}, JSON.stringify(text) + '\\n');
        return { stopReason: 'end_turn' };
      })
      .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
    await connection.closed;
    `,
  );
  config.write({
    ...config.read(),
    preferredAgent: { id: 'skills-test', command: process.execPath, args: [script] },
  });
  const openPathInExplorer = vi.fn<(path: string) => Promise<void>>().mockResolvedValue(undefined);
  // 先经宿主创建目录，再预置覆盖以验证下次启动会读取本地技能。
  const initial = new WorkbenchHostController({ config, openPathInExplorer });
  host = initial;
  expect(initial.getSnapshot().skillsState).toMatchObject({
    overridesDir: skillsDir,
    lastReloadedAt: expect.any(String),
  });
  expect(existsSync(skillsDir)).toBe(false);
  const directoryStates = vi.fn();
  initial.subscribe(({ skillsState }) => directoryStates(skillsState));
  await initial.dispatch({ type: 'open_skills_directory' });
  expect(directoryStates).toHaveBeenCalledExactlyOnceWith(initial.getSnapshot().skillsState);
  expect(openPathInExplorer).toHaveBeenCalledExactlyOnceWith(skillsDir);
  expect(readFileSync(join(skillsDir, 'README.md'), 'utf8')).toContain('references/');
  const guidePath = join(skillsDir, 'references', 'workflow.md');
  writeFileSync(guidePath, '# 启动加载的工作流');
  await initial.close();

  const controller = new WorkbenchHostController({ config });
  host = controller;
  expect(controller.getSnapshot().skillsState.overriddenTopics).toEqual(['workflow']);
  await controller.dispatch({ type: 'create_work', directory, title: '合成技能工作区' });
  await controller.dispatch({ type: 'send_prompt', text: '第一轮' });
  const { LINETEST_SOCKET, LINETEST_TOKEN } = bridgeEnv.parse(
    JSON.parse(readFileSync(endpoint, 'utf8')),
  );
  const socket = createConnection(LINETEST_SOCKET);
  const lines = createInterface({ input: socket });
  try {
    await once(socket, 'connect');
    const responses = lines[Symbol.asyncIterator]();
    const next = async () => guideReply.parse(JSON.parse(String((await responses.next()).value)));
    socket.write(JSON.stringify({ token: LINETEST_TOKEN }) + '\n');
    expect((await next()).ready).toBe(true);
    const readGuide = async () => {
      socket.write(
        JSON.stringify({ id: 'guide', name: 'get_editing_guide', input: { topic: 'workflow' } }) +
          '\n',
      );
      return VideoToolSchemas.get_editing_guide.output.parse((await next()).output);
    };
    expect((await readGuide()).markdown).toBe('# 启动加载的工作流');

    writeFileSync(guidePath, '# 热重载的新工作流');
    writeFileSync(join(skillsDir, 'custom', 'example.md'), '# 合成自定义技能');
    writeFileSync(join(skillsDir, 'extra-bootstrap.md'), '合成首轮提示');
    const skillsStates = vi.fn();
    controller.subscribe(({ skillsState }) => skillsStates(skillsState));
    await controller.dispatch({ type: 'reload_director_skills' });
    expect(skillsStates).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ overriddenTopics: ['workflow'], customSkills: ['合成自定义技能'] }),
    );
    expect((await readGuide()).markdown).toBe('# 热重载的新工作流');
    rmSync(guidePath);
    await controller.dispatch({ type: 'reload_director_skills' });
    expect(await readGuide()).toEqual(getEditingGuide('workflow'));
  } finally {
    lines.close();
    socket.destroy();
  }

  await controller.dispatch({ type: 'send_prompt', text: '原会话第二轮' });
  await controller.dispatch({ type: 'create_conversation' });
  await controller.dispatch({ type: 'send_prompt', text: '新会话第一轮' });
  const [first, second, fresh] = readFileSync(prompts, 'utf8')
    .trim()
    .split('\n')
    .map((line) => z.array(z.string()).parse(JSON.parse(line)).join('\n'));
  expect(first).toContain('[Linetest 工作台导演上下文]');
  expect(first).not.toContain('合成首轮提示');
  expect(second).toBe('原会话第二轮');
  expect(fresh).toContain('合成自定义技能');
  expect(fresh).toContain('合成首轮提示');
  expect(fresh).toContain('必须通过宿主校验并提交修改卡');
  expect(fresh).toContain('禁止直改 linetest.json、解锁定稿、访问作品外路径');
});
