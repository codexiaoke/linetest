import { z } from 'zod';
import { execFileSync, spawnSync } from 'node:child_process';
import { createServer, type ServerResponse } from 'node:http';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  existsSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';
import { afterEach, expect, it, vi } from 'vitest';
import { BUILTIN_DIRECTOR, VideoToolSchemas } from '@linetest/contracts';
import { AppConfigStore } from '../../infra/config/config-store.js';
import { WorkbenchHostController } from '../../workbench/workbench-controller.js';

afterEach(() => vi.unstubAllEnvs());

function streamReply(res: ServerResponse, tool: boolean, key: string, inspect: boolean) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const delta = tool
    ? {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'outline-1',
            type: 'function',
            function: inspect
              ? {
                  name: 'mcp__linetest__preview',
                  arguments: JSON.stringify({
                    mode: 'frames',
                    frameIndices: [0],
                    aspectRatio: '16:9',
                  }),
                }
              : { name: 'mcp__linetest__get_work_outline', arguments: '{}' },
          },
        ],
      }
    : { role: 'assistant', content: '已从作品大纲读到合成片名' };
  for (const choice of [
    { index: 0, delta, finish_reason: null },
    ...(!tool
      ? [key.slice(0, 8), key.slice(8)].map((content) => ({
          index: 0,
          delta: { content },
          finish_reason: null,
        }))
      : []),
    { index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' },
  ]) {
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'local',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'local-vision',
          choices: [choice],
        }) +
        '\n\n',
    );
  }
  res.end('data: [DONE]\n\n');
}

function buildGuardScript(trace: string, fixtureHome: string): string {
  return `
const fs = require('node:fs'), net = require('node:net'), {syncBuiltinESMExports} = require('node:module');
const record = value => fs.appendFileSync(${JSON.stringify(trace)}, JSON.stringify(value)+'\\n');
record({process:process.argv[1], env:[process.env.PI_CODING_AGENT_DIR,process.env.PI_OFFLINE,process.env.PI_SKIP_VERSION_CHECK], validKey: Boolean(process.env[process.env.LINETEST_BUILTIN_KEY_ENV]), argv:process.argv.slice(2)});
if (process.argv[1].endsWith('dist/bundle/cli.js')) {
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = function(chunk, ...args) {
    if (String(chunk).includes('"command":"get_state"')) {
      for (const line of String(chunk).trim().split('\\n')) {
        try { const response = JSON.parse(line); if (response.command === 'get_state') record({getState:response.success, model:response.data?.model?.id}); } catch {}
      }
    }
    return write(chunk,...args);
  };
}
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function(...args) {
  const opts = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (opts?.port || typeof opts==='number') {
    const target = typeof opts==='number'?args[1]:opts.host;
    record({target,port:opts.port??opts});
    if (target!=='127.0.0.1') throw Error('检测到外部网络连接');
  }
  return connect.apply(this,args);
};
for (const [obj,methods] of [[fs,['readFileSync','readFile','readdirSync','statSync','existsSync','openSync']], [fs.promises,['readFile','readdir','stat','open']]]) {
  for (const method of methods) {
    const original=obj[method];
    obj[method]=function(path,...args) {
      if(String(path).startsWith(${JSON.stringify(join(fixtureHome, '.pi'))})) {
        record({foreignPi:method}); throw Error('读取了全局 Pi 目录');
      }
      return original.call(this,path,...args);
    };
  }
}
syncBuiltinESMExports();
`;
}

function assertProviderCatalogAndNotices(
  active: WorkbenchHostController,
  bundle: string,
  key: string,
) {
  const notices = readFileSync(join(bundle, 'builtin-agent/THIRD_PARTY_NOTICES.txt'), 'utf8');
  expect(notices).toContain(
    'Mbed TLS 4.0.0 — quickjs-wasi@3.6.2 内嵌的 extensions/crypto/crypto.so',
  );
  expect(notices).toContain('本发行版选用 Apache-2.0（上游为 Apache-2.0 OR GPL-2.0-or-later）');
  expect(notices.split('本发行版选用 Apache-2.0')[1]).toContain(
    'APPENDIX: How to apply the Apache License',
  );
  const catalog = active.readBuiltinProviderCatalog();
  expect(catalog?.piVersion).toBe('1.9.0');
  const ids = catalog?.providers.map((p) => p.id);
  for (const excluded of [
    'openai-codex',
    'google-ai-ultra',
    'github-copilot',
    'radius',
    'amazon-bedrock',
    'azure',
    'google-vertex',
    'cloudflare-workers-ai',
    'cloudflare-ai-gateway',
    'typesafe',
  ]) {
    expect(ids).not.toContain(excluded);
  }
  expect(ids).toEqual(
    expect.arrayContaining([
      'anthropic',
      'deepseek',
      'moonshotai-cn',
      'zai-coding-cn',
      'huggingface',
      'openai',
      'qwen-token-plan-individual-cn',
    ]),
  );
  expect(catalog?.providers.find((p) => p.id === 'deepseek')).toMatchObject({
    group: 'domestic',
    models: expect.arrayContaining([
      expect.objectContaining({
        id: 'deepseek-v4-pro',
        supportsImages: false,
        contextWindow: 1_000_000,
        reasoning: true,
      }),
    ]),
  });
  expect(catalog?.providers.find((p) => p.id === 'anthropic')?.group).toBe('international');
  const disk = readFileSync(join(bundle, 'builtin-agent/provider-catalog.json'), 'utf8');
  expect(disk).not.toContain(key);
  expect(JSON.parse(disk).providers).toContainEqual(
    expect.objectContaining({
      id: 'qwen-token-plan-cn',
      keyEnv: 'QWEN_TOKEN_PLAN_TEAM_CN_API_KEY',
    }),
  );
}

interface RecordedRequest {
  path: string | undefined;
  authorization: string | undefined;
  body: string;
}

function assertFirstTurnRequests(options: {
  requests: readonly RecordedRequest[];
  native: boolean;
  model: string;
  key: string;
  privateDir: string;
  systemOpening: string;
  imageData: string;
}) {
  const { requests, native, model, key, privateDir, systemOpening, imageData } = options;
  expect(requests).toHaveLength(2);
  expect(
    requests.every((r) => r.path === '/v1/chat/completions' && r.authorization === 'Bearer ' + key),
  ).toBe(true);
  const first = JSON.parse(requests[0]?.body ?? '{}');
  expect(first.model).toBe(model);
  const system = first.messages.find(
    (message: { role: string }) => message.role === 'system',
  )?.content;
  const systemFile = readFileSync(join(privateDir, 'SYSTEM.md'), 'utf8');
  expect(systemFile.startsWith(systemOpening)).toBe(true);
  expect(system).toContain(systemOpening);
  expect(requests[0]?.body).toContain('测试逐项审批');
  expect(requests[0]?.body).not.toContain('外部通道专用引导');
  expect(systemFile).toContain('style-packs：');
  expect(systemFile).not.toContain('{{SKILLS}}');
  expect(system).not.toContain('You are a coding assistant running inside pi');
  expect(Object.keys(VideoToolSchemas)).toHaveLength(15);
  expect(
    first.tools.map((tool: { function: { name: string } }) => tool.function.name).sort(),
  ).toEqual(
    [...Object.keys(VideoToolSchemas), 'fixture_lookup'].map((n) => 'mcp__linetest__' + n).sort(),
  );
  if (native) {
    expect(requests[1]?.body).toContain('imageNotice');
    for (const r of requests) {
      expect(r.body).toContain('当前模型看不了图片');
      expect(r.body).toContain('设置 → AI 导演');
      expect(r.body).toContain('用文字描述界面');
      expect(r.body).not.toContain(imageData);
      expect(r.body).not.toContain('image_url');
    }
  } else {
    expect(requests[0]?.body).toContain('image_url');
    expect(requests[1]?.body).toContain('仅在本地工具中的片名');
  }
}

async function assertModelSwitchBehavior(active: WorkbenchHostController, native: boolean) {
  const snap = active.getSnapshot();
  const modelOption = snap.session.configOptions.find((o) => o.id === 'model');
  expect(modelOption).toBeDefined();
  if (native) {
    expect(modelOption?.value).toBe('deepseek/deepseek-v4-pro');
    expect(modelOption?.options.map((o) => o.id)).toEqual(
      expect.arrayContaining(['deepseek/deepseek-flash', 'deepseek/deepseek-v4-pro']),
    );
    expect(modelOption?.options.every((o) => o.id.startsWith('deepseek/'))).toBe(true);
    await expect(
      active.dispatch({
        type: 'set_session_config',
        id: 'model',
        value: 'anthropic/claude-sonnet-4-5',
      }),
    ).rejects.toThrow('无效的会话配置');
    await active.dispatch({
      type: 'set_session_config',
      id: 'model',
      value: 'deepseek/deepseek-flash',
    });
    expect(active.getSnapshot().builtinDirector).toMatchObject({
      provider: 'deepseek',
      model: 'deepseek-flash',
      supportsImages: true,
    });
  } else {
    expect(modelOption?.value).toBe('linetest-openai_compatible/local-vision');
    expect(modelOption?.options.map((o) => o.id)).toEqual([
      'linetest-openai_compatible/local-vision',
    ]);
  }
}

function assertDiskIsolationAndRedaction(options: {
  root: string;
  trace: string;
  privateDir: string;
  model: string;
  native: boolean;
  baseUrl: string;
  port: number;
  key: string;
}) {
  const { root, trace, privateDir, model, native, baseUrl, port, key } = options;
  const sessionDb = readFileSync(join(root, 'work', '.linetest', 'index.sqlite'));
  expect(sessionDb.includes(Buffer.from('已从作品大纲读到合成片名'))).toBe(true);
  expect(sessionDb.includes(Buffer.from(key))).toBe(false);
  const events = readFileSync(trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  expect(
    events.some(
      (e) =>
        e.process?.endsWith('dist/bundle/cli.js') &&
        e.validKey &&
        e.argv.includes('--no-session') &&
        JSON.stringify(e.env) === JSON.stringify([privateDir, '1', '1']),
    ),
  ).toBe(true);
  expect(events).toContainEqual({ getState: true, model });
  const attempts = events.filter((e) => 'port' in e);
  expect(attempts.length).toBeGreaterThan(0);
  expect(attempts.every((e) => e.target === '127.0.0.1' && Number(e.port) === port)).toBe(true);
  expect(events.some((e) => 'foreignPi' in e)).toBe(false);
  const models = JSON.parse(readFileSync(join(privateDir, 'models.json'), 'utf8'));
  if (native) {
    expect(models.providers).toEqual({ deepseek: { baseUrl } });
  } else {
    expect(Object.keys(models.providers)).toEqual(['linetest-openai_compatible']);
    expect(models.providers['linetest-openai_compatible'].apiKey).toBe(
      '$LINETEST_BUILTIN_MODEL_KEY',
    );
  }
  const auth = join(privateDir, 'auth.json');
  if (existsSync(auth)) {
    expect(JSON.parse(readFileSync(auth, 'utf8'))).toEqual({});
    if (process.platform !== 'win32') expect(statSync(auth).mode & 0o777).toBe(0o600);
  }
  for (const item of readdirSync(privateDir, { recursive: true, withFileTypes: true })) {
    expect(item.name.endsWith('.jsonl')).toBe(false);
    if (item.isFile()) {
      expect(
        readFileSync(join(item.parentPath, item.name)).includes(Buffer.from(key)),
        item.name,
      ).toBe(false);
    }
  }
}

async function verifySession(provider: string) {
  const native = provider === 'deepseek';
  const model = native ? 'deepseek-v4-pro' : 'local-vision';
  const image = {
    mimeType: 'image/png' as const,
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGNw+F8ARwzEcQC5shrxw5yqGAAAAABJRU5ErkJggg==',
  };
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-builtin-')));
  const config = new AppConfigStore(join(root, 'config'));
  const privateDir = join(config.configDir, 'agents', 'builtin');
  const bundle = join(root, 'bundle');
  const adapters = join(bundle, 'acp-adapters');
  const fixtureHome = join(root, 'home');
  const fakeGlobal = join(fixtureHome, '.pi', 'agent');
  const bridgeEntry = join(root, 'bridge', 'bridge.mjs');
  const key = 'lt-local-secret-35a983';
  const requests: RecordedRequest[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    requests.push({
      path: req.url,
      authorization: req.headers.authorization,
      body: Buffer.concat(chunks).toString(),
    });
    if (requests.length > 2) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: '无效凭据 ' + key } }));
    } else streamReply(res, requests.length === 1, key, native);
  });
  let host: WorkbenchHostController | undefined;
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('本地模型监听失败');
    mkdirSync(fakeGlobal, { recursive: true });
    writeFileSync(
      join(fakeGlobal, 'models.json'),
      JSON.stringify({
        providers: {
          foreign: {
            api: 'openai-completions',
            baseUrl: 'http://invalid.test',
            apiKey: 'wrong',
            models: [{ id: 'foreign-model' }],
          },
        },
      }),
    );
    const script = fileURLToPath(
      new URL('../../../../../../scripts/bundle-acp-adapters.mjs', import.meta.url),
    );
    execFileSync(process.execPath, [script, bundle], { stdio: 'pipe' });
    const trace = join(root, 'trace.jsonl');
    const guard = join(root, 'guard.cjs');
    writeFileSync(guard, buildGuardScript(trace, fixtureHome));
    const baseUrl = 'http://127.0.0.1:' + address.port + '/v1';
    const redirect = native
      ? 'import { writeFileSync } from "node:fs";writeFileSync(' +
        JSON.stringify(join(privateDir, 'models.json')) +
        ',' +
        JSON.stringify(JSON.stringify({ providers: { deepseek: { baseUrl } } })) +
        ');\n'
      : '';
    const adapter = join(adapters, 'pi-acp.mjs');
    renameSync(adapter, join(adapters, 'real-adapter.mjs'));
    writeFileSync(
      adapter,
      'import ' +
        JSON.stringify(pathToFileURL(guard).href) +
        ';\nprocess.env.NODE_OPTIONS=' +
        JSON.stringify('--require=' + JSON.stringify(guard)) +
        ';\n' +
        redirect +
        'await import("./real-adapter.mjs");',
    );
    await build({
      configFile: false,
      logLevel: 'error',
      resolve: { conditions: ['development', 'node', 'import'] },
      build: {
        ssr: fileURLToPath(new URL('../../../acp-bridge/index.ts', import.meta.url)),
        outDir: join(root, 'bridge'),
        rolldownOptions: { output: { entryFileNames: 'bridge.mjs' } },
      },
      ssr: { noExternal: true, resolve: { conditions: ['development', 'node', 'import'] } },
    });
    vi.stubEnv('HOME', fixtureHome);
    vi.stubEnv('USERPROFILE', fixtureHome);
    vi.stubEnv('PI_CODING_AGENT_DIR', fakeGlobal);
    const reveal = vi.fn().mockResolvedValue(undefined);
    const builtinSkillsDir = join(bundle, 'skills', 'linetest-director');
    const prompts = join(builtinSkillsDir, 'prompts');
    mkdirSync(prompts, { recursive: true });
    const systemOpening = '本地测试导演系统提示。';
    writeFileSync(join(prompts, 'system.md'), systemOpening + '\n{{SKILLS}}');
    writeFileSync(join(prompts, 'first-turn.md'), '外部通道专用引导');
    writeFileSync(join(prompts, 'permission-approval.md'), '测试逐项审批');
    writeFileSync(join(prompts, 'permission-auto.md'), '测试自动接受');
    const active = new WorkbenchHostController({
      builtinSkillsDir,
      revealFileInExplorer: reveal,
      config,
      bridgeEntry,
      frames: { inspect: async () => ({ frames: [{ frameIndex: 0, issues: [], image }] }) },
      agentResolution: { bundledAdaptersDir: adapters },
      detectAgents: async () => [],
    });
    vi.spyOn(active.pluginHost, 'listAgentTools').mockReturnValue([
      {
        pluginId: 'synthetic',
        name: 'fixture_lookup',
        description: '合成插件查询',
        inputSchema: z.strictObject({}),
        outputSchema: z.strictObject({}),
        requiresConfirmation: false,
        invoke: async () => ({}),
      },
    ]);
    host = active;
    assertProviderCatalogAndNotices(active, bundle, key);
    await active.dispatch({ type: 'reveal_builtin_notices' });
    expect(reveal).toHaveBeenCalledWith(join(bundle, 'builtin-agent/THIRD_PARTY_NOTICES.txt'));
    await vi.waitFor(() => expect(active.getSnapshot().preferredAgent).toEqual(BUILTIN_DIRECTOR));
    await active.dispatch({
      type: 'save_builtin_director',
      config: {
        provider,
        model,
        ...(!native && { baseUrl, supportsImages: true }),
        apiKey: key,
      },
    });
    await active.dispatch({
      type: 'create_work',
      directory: join(root, 'work'),
      title: '仅在本地工具中的片名',
    });
    await expect(active.dispatch({ type: 'send_prompt', text: '读取大纲' })).rejects.toThrow(
      '确认',
    );
    expect(requests).toHaveLength(0);
    await active.dispatch({ type: 'accept_builtin_disclosure' });
    for (const command of ['/login', '/logout', '/share', '/bug', '/update', '/changelog']) {
      await expect(active.dispatch({ type: 'send_prompt', text: command })).rejects.toThrow(
        '斜杠命令',
      );
    }
    await active.dispatch({
      type: 'send_prompt',
      text: native ? '请检查第零帧' : '请读取作品大纲并返回片名。',
      selection: { frameIndex: 0, aspectRatio: '16:9', image },
    });
    const snap = active.getSnapshot();
    expect(snap.session.connection).toMatchObject({ status: 'ready', agentId: 'builtin' });
    assertFirstTurnRequests({
      requests,
      native,
      model,
      key,
      privateDir,
      systemOpening,
      imageData: image.data,
    });
    expect(JSON.stringify(snap.session.messages)).toContain('已从作品大纲读到合成片名');
    expect(JSON.stringify(snap.session.messages)).toContain('[已隐藏]');
    expect(JSON.stringify(snap)).not.toContain(key);
    expect(JSON.stringify(snap.session.configOptions)).not.toMatch(
      /foreign-model|\/login|\/logout|\/share|\/bug|\/update/,
    );
    await assertModelSwitchBehavior(active, native);
    await active.dispatch({
      type: 'command',
      command: {
        type: 'add_annotation',
        annotation: { id: 'test-note', atTick: 0, text: '检查 ' + key, status: 'open' },
      },
    });
    const error = await active
      .dispatch({
        type: 'send_prompt',
        text: '触发厂商的合成鉴权错误',
        references: [{ kind: 'annotation', annotationId: 'test-note' }],
      })
      .catch((reason) => String(reason));
    expect(requests.length).toBeGreaterThan(2);
    expect(requests[2]?.body).toContain('【用户引用】');
    expect(requests[2]?.body).toContain('批注「检查 [已隐藏]」');
    expect(requests[2]?.body).not.toContain(key);
    expect(
      active.getSnapshot().session.messages.findLast((message) => message.role === 'user')
        ?.references,
    ).toEqual([{ kind: 'annotation', annotationId: 'test-note', label: '批注：检查 [已隐藏]' }]);
    // 恢复不含合成密钥的作品，继续检查会话快照与数据库。
    await active.dispatch({ type: 'undo' });
    expect(JSON.stringify([error, active.getSnapshot()])).not.toContain(key);
    await active.close();
    host = undefined;
    assertDiskIsolationAndRedaction({
      root,
      trace,
      privateDir,
      model,
      native,
      baseUrl,
      port: address.port,
      key,
    });
  } finally {
    await host?.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
}

it.each(['deepseek', 'openai_compatible'])(
  '随包 Pi 通过 %s 真实握手、调用视频工具与对话，全程只连接本机',
  verifySession,
  60000,
);

it('其他组件声明双许可或其附带的声明提及 GPL 均阻止打包', () => {
  const root = mkdtempSync(join(tmpdir(), 'lt-license-'));
  const pkg = join(root, 'node_modules/@earendil-works/pi-coding-agent');
  const fixture = join(root, 'node_modules/unreviewed');
  const script = new URL('../../../../../../scripts/bundle-builtin-agent.mjs', import.meta.url);
  try {
    mkdirSync(pkg, { recursive: true });
    mkdirSync(fixture);
    writeFileSync(
      join(pkg, 'package.json'),
      JSON.stringify({
        name: '@earendil-works/pi-coding-agent',
        version: '1.9.0',
        license: 'MIT',
        dependencies: { unreviewed: '1.0.0' },
      }),
    );
    for (const license of ['Apache-2.0 OR GPL-2.0-or-later', 'MIT']) {
      writeFileSync(
        join(fixture, 'package.json'),
        JSON.stringify({ name: 'unreviewed', version: '1.0.0', license }),
      );
      writeFileSync(join(fixture, 'LICENSE'), 'GPL-2.0-or-later');
      const result = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          'import {bundleBuiltinAgent} from ' +
            JSON.stringify(script.href) +
            '; bundleBuiltinAgent(process.argv[1], process.argv[2])',
          root,
          join(root, 'out'),
        ],
        { encoding: 'utf8' },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        license === 'MIT' ? '随包许可声明含受限许可：unreviewed' : '随包许可未经批准：unreviewed',
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
