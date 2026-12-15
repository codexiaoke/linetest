import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { app, session } from 'electron';
import { BuiltinWorkerHost, type WorkerState } from '../builtin/worker-host.js';
import { readBuiltinCatalog } from '../builtin/builtin-provider-catalog.js';

const key = 'sk-synthetic-worker-key';
const directory = process.env.WORKER_BUNDLE ?? '';
const entryPath = join(directory, 'worker-entry.mjs');
const options = { entryPath, testMode: true };
const probe = { provider: 'deepseek', model: 'deepseek-v4-pro', apiKey: key };
const requests: IncomingMessage[] = [];
const partition = 'linetest-builtin-director';

function event(data: object, name?: string) {
  return (name ? 'event: ' + name + '\n' : '') + 'data: ' + JSON.stringify(data) + '\n\n';
}

// 只提供各 API 的最小结束事件，认证、请求格式和流解析交由真实厂商实现。
function mock(req: IncomingMessage, res: ServerResponse) {
  requests.push(req);
  const path = req.url ?? '';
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
    await host.dispose();
    await checkIsolation(baseUrl);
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
