import { BUILTIN_DIRECTOR } from '@linetest/contracts';
import { WorkbenchHostController } from '../../workbench/workbench-controller.js';
import { AppConfigStore } from '../../infra/config/config-store.js';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { app, session } from 'electron';
import { BuiltinWorkerHost, type WorkerState } from '../builtin/worker-host.js';
import { SessionLog, WorkRepository } from '../../domains/work/index.js';
import { coreDomain } from '../../infra/ports.js';
import { BuiltinDirectorHost } from '../builtin/engine/index.js';
import { DirectorSkillsLoader } from '../session/skills-loader.js';
import { readBuiltinCatalog } from '../builtin/builtin-provider-catalog.js';

const key = 'sk-synthetic-worker-key';
const directory = process.env.WORKER_BUNDLE ?? '';
const entryPath = join(directory, 'worker-entry.mjs');
const options = { entryPath, testMode: true };
const probe = { provider: 'deepseek', model: 'deepseek-v4-pro', apiKey: key };
const requests: IncomingMessage[] = [];
const payloads: string[] = [];
const reference = 'aW1hZ2UtcmVmZXJlbmNl';
const frame = 'ZnJhbWUtcmVzdWx0';
const partition = 'linetest-builtin-director';

function event(data: object, name?: string) {
  return (name ? 'event: ' + name + '\n' : '') + 'data: ' + JSON.stringify(data) + '\n\n';
}

async function modelReply(req: IncomingMessage, res: ServerResponse) {
  let body = '';
  req.setEncoding('utf8');
  for await (const chunk of req) body += chunk;
  payloads.push(body);
  const path = req.url ?? '';
  if (path.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(
      JSON.stringify(
        path.includes('/google/')
          ? { models: [{ name: 'models/test' }] }
          : { data: [{ id: 'test' }] },
      ),
    );
  }
  if (path.includes('/retry/') && body.includes('"model":"primary"')) {
    res.writeHead(429, { 'retry-after': '0', 'content-type': 'application/json' });
    return res.end(JSON.stringify({ error: { message: '限流 ' + key } }));
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (delta: object, finish_reason: string | null) =>
    res.write(event({ choices: [{ index: 0, delta, finish_reason }] }));
  if (
    (path.includes('/engine/') && payloads.length === 1) ||
    (path.includes('/tools/') && !body.includes('回执')) ||
    path.includes('/breaker/')
  ) {
    send({ reasoning_content: '检查画面' }, null);
    send(
      {
        tool_calls: [
          {
            index: 0,
            id: 'call-' + payloads.length,
            type: 'function',
            function: { name: 'preview', arguments: '{"mode":"frames","frameIndices":[0]}' },
          },
        ],
      },
      'tool_calls',
    );
  } else {
    send({ content: '完成 ' + key.slice(0, 8) }, null);
    send({ content: key.slice(8) }, path.includes('/length/') ? 'length' : 'stop');
  }
  res.end('data: [DONE]\n\n');
}

// 只提供各 API 的最小结束事件，认证、请求格式和流解析交由真实厂商实现。
function mock(req: IncomingMessage, res: ServerResponse) {
  requests.push(req);
  const path = req.url ?? '';
  if (path.startsWith('/turn/')) return void modelReply(req, res);
  if (path.includes('/hang/')) return;
  if (path.includes('/redirect/')) {
    res.writeHead(307, { location: '/unexpected' });
    return res.end();
  }
  if (path.includes('/fail/')) {
    res.writeHead(401, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ error: { message: '模拟回显 ' + key } }));
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'set-cookie': 'worker=private' });
  if (path.includes('streamGenerateContent'))
    return res.end(
      event({ candidates: [{ content: { parts: [{ text: 'Hi' }] }, finishReason: 'STOP' }] }),
    );
  if (path.includes('/responses'))
    return res.end(
      event({
        type: 'response.completed',
        response: { id: 'r1', status: 'completed', output: [] },
      }),
    );
  if (path.includes('/messages')) {
    res.write(event({ type: 'message_start', message: { id: 'a1', usage: {} } }, 'message_start'));
    res.write(
      event({ type: 'message_delta', delta: { stop_reason: 'end_turn' } }, 'message_delta'),
    );
    return res.end(event({ type: 'message_stop' }, 'message_stop'));
  }
  res.end(
    event({ choices: [{ index: 0, delta: { content: 'Hi' }, finish_reason: 'stop' }] }) +
      'data: [DONE]\n\n',
  );
}

async function checkCatalog(host: BuiltinWorkerHost, baseUrl: string) {
  const catalog = readBuiltinCatalog(join(directory, 'provider-catalog.json'));
  assert(catalog);
  const pong = await host.ping();
  assert.equal(pong.piAiVersion, '1.9.0');
  assert(pong.netFetchAvailable && pong.cleanEnv && pong.agentCoreAvailable);
  assert.deepEqual(
    pong.providers,
    catalog.providers.map(({ id }) => id),
  );
  assert.equal(pong.providers.length, 34);
  await session.defaultSession.cookies.set({ url: baseUrl, name: 'app', value: 'private' });
  for (const { id, models } of catalog.providers) {
    const model = models[0];
    assert(model);
    const count = requests.length;
    try {
      await host.probeConnection({ provider: id, model: model.id, apiKey: key, baseUrl });
    } catch (error) {
      throw new Error('厂商探测失败 ' + id + ' 请求数 ' + (requests.length - count), {
        cause: error,
      });
    }
    assert.equal(requests.length, count + 1, id);
    const req = requests.at(-1);
    assert.equal(req?.method, 'POST', id);
    assert.equal(req?.headers.cookie, undefined);
    assert(
      [req?.headers.authorization, req?.headers['x-api-key'], req?.headers['x-goog-api-key']].some(
        (value) => value?.includes(key),
      ),
      id,
    );
  }
  assert.equal((await session.defaultSession.cookies.get({ name: 'worker' })).length, 0);
  await host.probeConnection({
    provider: 'openai_compatible',
    model: 'local',
    apiKey: key,
    baseUrl,
  });
  assert.equal(requests.at(-1)?.url, '/chat/completions');
}

async function checkNetwork(host: BuiltinWorkerHost, baseUrl: string) {
  const count = requests.length;
  await assert.rejects(
    host.probeConnection({ ...probe, provider: 'amazon-bedrock', baseUrl }),
    /厂商/,
  );
  await assert.rejects(
    host.probeConnection({ ...probe, baseUrl: baseUrl + '/redirect' }),
    /连接失败/,
  );
  assert.equal(requests.length, count + 1);
  await assert.rejects(
    host.probeConnection({ ...probe, baseUrl: baseUrl + '/fail' }),
    (error) =>
      error instanceof Error && error.message.includes('连接失败') && !error.message.includes(key),
  );
  await assert.rejects(
    host.probeConnection({ ...probe, baseUrl: baseUrl + '/hang', timeoutMs: 250 }),
    /超时/,
  );
  const network = session.fromPartition(partition);
  assert.equal(network.isPersistent(), false);
  // 只改变本次测试的内存分区；代理收到绝对地址才能证明请求沿用 Chromium 的会话设置。
  await network.setProxy({
    mode: 'fixed_servers',
    proxyRules: baseUrl,
    proxyBypassRules: '<-loopback>',
  });
  try {
    await host.probeConnection({ ...probe, baseUrl: 'http://127.0.0.1:12345' });
    assert.equal(requests.at(-1)?.url, 'http://127.0.0.1:12345/chat/completions');
  } finally {
    await network.setProxy({ mode: 'direct' });
  }
}

async function checkIsolation(baseUrl: string) {
  const states: WorkerState[] = [];
  const host = new BuiltinWorkerHost({ ...options, onStateChange: (state) => states.push(state) });
  try {
    await host.start();
    await assert.rejects(host.testErrorIsolation('simulate_stream_error'), /响应流/);
    await assert.rejects(host.testErrorIsolation('simulate_rejection'), /响应流/);
    await host.ping();
    await assert.rejects(host.testErrorIsolation('simulate_fatal_error'), /致命|退出|断开/);
    assert.deepEqual(states, ['starting', 'ready', 'failed']);
  } finally {
    await host.dispose();
  }
  const previous = new Set(app.getAppMetrics().map(({ pid }) => pid));
  const next = new BuiltinWorkerHost({ entryPath });
  try {
    await next.start();
    await assert.rejects(next.testErrorIsolation('simulate_stream_error'), /不支持/);
    const child = app
      .getAppMetrics()
      .find((item) => !previous.has(item.pid) && item.name === 'Linetest Builtin Director');
    assert(child);
    const entered = once(server, 'request');
    const pending = assert.rejects(
      next.probeConnection({ ...probe, baseUrl: baseUrl + '/hang' }),
      /退出|断开/,
    );
    await entered;
    process.kill(child.pid, 'SIGKILL');
    await pending;
    await assert.rejects(next.ping(), /未就绪/);
  } finally {
    await next.dispose();
  }
}

function turn(baseUrl: string, turnId: string) {
  const config = {
    provider: 'openai_compatible',
    apiKey: key,
    model: 'primary',
    baseUrl: baseUrl + '/turn/' + turnId,
    customModel: { supportsImages: true, reasoning: true, contextWindow: 16000 },
    compat: { reasoningContentField: true },
  };
  const images = [{ type: 'image' as const, data: reference, mimeType: 'image/png' }];
  return {
    turnId,
    conversationId: 'conversation',
    systemPrompt: '导演',
    config,
    transcript: [],
    tools: [
      {
        name: 'preview',
        description: '抽帧',
        parameters: { type: 'object', properties: { mode: { type: 'string' } } },
      },
    ],
    userMessage: { text: '检查', images },
  };
}

async function checkLoop(host: BuiltinWorkerHost, baseUrl: string) {
  const request = turn(baseUrl, 'tools');
  const { config } = request;
  const events: string[] = [];
  const unsubscribe = host.subscribeTurnEvents((e) => {
    events.push(JSON.stringify(e));
  });
  for (const apiFormat of [
    'openai-completions',
    'google-generative-ai',
    'anthropic-messages',
  ] as const) {
    const models = await host.fetchModels({
      ...config,
      apiFormat,
      baseUrl:
        baseUrl +
        (apiFormat === 'google-generative-ai' ? '/turn/google/' : '/turn/list/') +
        apiFormat,
    });
    assert.deepEqual(models.models, ['test']);
  }
  const vision = await host.visionAnalyze({
    visionConfig: { ...config, baseUrl: baseUrl + '/turn/vision' },
    images: request.userMessage.images,
    prompt: '检查构图',
  });
  assert(vision.report.includes('完成') && !vision.report.includes(key));
  payloads.length = 0;
  let listen: () => void = () => {};
  const received = new Promise<string>((resolve) => {
    listen = host.subscribeTurnEvents((e) => {
      if (e.type === 'tool_call') resolve(e.callId);
    });
  });
  const pending = host.startTurn(request);
  const callId = await Promise.race([
    received,
    pending.then((result) => {
      throw new Error('工具没有执行 ' + JSON.stringify(result));
    }),
  ]);
  await host.steerTurn(request.turnId, '补充要求');
  await host.sendToolResult({
    turnId: request.turnId,
    callId,
    isError: false,
    content: [
      { type: 'text', text: '回执' },
      { type: 'image', mimeType: 'image/png', data: frame },
    ],
  });
  const result = await pending;
  listen();
  assert.equal(result.stopReason, 'stop');
  assert.equal(payloads.length, 2);
  assert(payloads[0]?.includes(reference) && payloads[0]?.includes('抽帧'));
  // 单轮内内存消息保持 append-only 不原地改写旧图，保护 Prompt Cache 前缀稳定。
  assert(payloads[1]?.includes(reference) && payloads[1]?.includes(frame));
  assert(payloads[1]?.includes('补充要求') && payloads[1]?.includes('reasoning_content'));
  assert(
    events.some((s) => s.includes('steer_drained')) &&
      events.some((s) => s.includes('usage_update')),
  );
  assert(!events.join('').includes(reference) && !events.join('').includes(frame));
  assert(!events.join('').includes(key));
  const compact = await host.compactTurn({
    turnId: 'compact',
    transcript: result.finalTranscript,
    contextWindow: 16000,
  });
  assert(compact.summary.includes('<video-production-summary>'));
  assert(compact.usage && compact.usage.contextTokens > 0 && compact.usage.compactAtRatio === 0.85);
  const replay = await host.startTurn({
    ...turn(baseUrl, 'resume'),
    transcript: compact.transcript,
  });
  assert.equal(replay.stopReason, 'stop');
  assert(!payloads.at(-1)?.includes(frame));
  unsubscribe();
}

async function checkScheduling(host: BuiltinWorkerHost, baseUrl: string) {
  const events: string[] = [];
  const unsubscribe = host.subscribeTurnEvents((e) => {
    events.push(JSON.stringify(e));
    if (e.type !== 'tool_call') return;
    if (e.turnId === 'tools') void host.cancelTurn(e.turnId);
    else
      void host.sendToolResult({
        turnId: e.turnId,
        callId: e.callId,
        content: [{ type: 'text', text: '调用失败' }],
        isError: true,
      });
  });
  const cancelled = await host.startTurn(turn(baseUrl, 'tools'));
  assert.equal(cancelled.stopReason, 'aborted');
  payloads.length = 0;
  const truncated = await host.startTurn(turn(baseUrl, 'length'));
  assert.equal(truncated.stopReason, 'length');
  assert.equal(payloads.length, 6);
  payloads.length = 0;
  await host.startTurn(turn(baseUrl, 'breaker'));
  assert.equal(payloads.length, 4);
  assert(payloads[3]?.includes('熔断'));
  assert.equal(
    events.filter((s) => s.includes('"type":"tool_call"') && s.includes('breaker')).length,
    3,
  );
  payloads.length = 0;
  const retry = turn(baseUrl, 'retry');
  const final = await host.startTurn({
    ...retry,
    config: { ...retry.config, fallbackModelId: 'backup' },
  });
  assert.equal(final.stopReason, 'stop');
  assert.equal(final.usage.modelId, 'backup');
  assert.equal(payloads.length, 4);
  assert.equal(events.filter((s) => s.includes('后重试')).length, 2);
  assert(events.some((s) => s.includes('备用模型')));
  assert(!events.join('').includes(key));
  unsubscribe();
}

// 使用真实宿主、隔离 SQLite、端口和 Pi 往返，只有模型与画布抽帧由合成夹具提供。
async function checkEngine(baseUrl: string) {
  const root = join(process.cwd(), 'engine');
  const repo = WorkRepository.create(root, coreDomain.create('引擎测试', '16:9'));
  const log = new SessionLog(repo.index, () => {});
  const id = log.createConversation();
  let calls = 0;
  const director = new BuiltinDirectorHost(
    {
      workDirectory: root,
      log,
      skills: new DirectorSkillsLoader({ builtinDir: root }),
      getActiveConversationId: () => log.state.activeConversationId,
      getPermissionMode: () => 'full_access',
      isDisclosureAccepted: () => true,
      getWebResearchConfig: () => ({ enabled: false }),
      getWorkStateDigest: () => '主画面',
      readTranscript: (conversation) => repo.index.getAgentTranscript(conversation),
      saveTranscript: (record) => repo.index.saveAgentTranscript(record),
      deleteTranscript: (conversation) => repo.index.deleteAgentTranscript(conversation),
      resolveTurnReferences: () => ({ references: [], text: '' }),
      listPluginTools: () => [],
      executeVideoTool: async (name, _input, _signal, conversation) => {
        assert.equal(name, 'preview');
        assert.equal(conversation, id);
        calls++;
        return {
          frames: [
            {
              frameIndex: 0,
              image: { mimeType: 'image/png', data: frame },
              issues: [{ kind: 'overlap', message: '重叠', elementIds: ['a', 'b'] }],
            },
          ],
        };
      },
    },
    {
      builtinDirector: {
        provider: 'openai_compatible',
        apiKey: key,
        model: 'primary',
        baseUrl: baseUrl + '/turn/engine',
        supportsImages: true,
      },
      createWorker: (onStateChange) => new BuiltinWorkerHost({ entryPath, onStateChange }),
    },
  );
  try {
    payloads.length = 0;
    await director.prompt('抽帧检查画面');
    assert.equal(calls, 1);
    assert.equal(payloads.length, 2);
    assert(payloads[1]?.includes('需修复问题') && payloads[1]?.includes(frame));
    await director.prompt('继续');
    assert(payloads[2]?.includes('历史图片引用') && !payloads[2]?.includes(frame));
    const history = JSON.stringify(repo.index.getAgentTranscript(id));
    assert(history.includes('抽帧检查画面') && history.includes('继续'));
    assert(!history.includes(frame) && !history.includes(key));
    assert(!JSON.stringify(log.state).includes(key));
    assert.equal(log.state.prompting, false);
  } finally {
    await director.close();
    repo.close();
  }
}

/** 从桌面派发入口穿过真实 Worker 和回环模型接口，验证进程隔离与双向接线。 */
async function checkWorkbench(baseUrl: string) {
  const host = new WorkbenchHostController({
    config: new AppConfigStore(join(process.cwd(), 'config')),
    agentResolution: { bundledAdaptersDir: join(directory, '..', 'acp-adapters') },
  });
  const provider = {
    provider: 'custom',
    id: 'gateway',
    name: '合成接口',
    baseUrl: baseUrl + '/turn/workbench',
    apiFormat: 'openai-completions',
    customModels: [{ id: 'test', supportsImages: false, reasoning: false, contextWindow: 32000 }],
  };
  try {
    await host.dispatch({ type: 'set_preferred_agent', preferredAgent: BUILTIN_DIRECTOR });
    await host.dispatch({ type: 'save_builtin_provider', provider: { ...provider, apiKey: key } });
    const request = { provider, preserveSecret: true };
    assert.deepEqual(await host.fetchBuiltinProviderModels(request), ['test']);
    await host.dispatch({ type: 'test_builtin_provider', ...request });
    await host.dispatch({
      type: 'create_work',
      directory: join(process.cwd(), 'workbench'),
      title: '接线测试',
    });
    const send = () => host.dispatch({ type: 'send_prompt', text: '工作台发送' });
    await assert.rejects(send(), /发送说明/);
    await host.dispatch({ type: 'accept_builtin_disclosure' });
    await send();
    const snapshot = host.getSnapshot();
    assert.equal(snapshot.session.connection.status, 'ready');
    assert(JSON.stringify(snapshot.session.messages).includes('完成'));
    assert(!JSON.stringify(snapshot).includes(key));
  } finally {
    await host.close();
  }
}

const server = createServer(mock);
async function run() {
  assert.equal(process.env.OPENAI_API_KEY, 'synthetic-host-secret');
  const host = new BuiltinWorkerHost(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const baseUrl = 'http://127.0.0.1:' + address.port;
  try {
    await host.start();
    await checkCatalog(host, baseUrl);
    await checkNetwork(host, baseUrl);
    await checkLoop(host, baseUrl);
    await checkScheduling(host, baseUrl);
    await host.dispose();
    await checkIsolation(baseUrl);
    await checkEngine(baseUrl);
    await checkWorkbench(baseUrl);
  } finally {
    await host.dispose();
    server.closeAllConnections();
    server.close();
  }
}

app.setPath('userData', process.cwd());
app.on('window-all-closed', () => {});
app
  .whenReady()
  .then(run)
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
