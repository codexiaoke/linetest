import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BuiltinProviderCatalogSchema } from '@linetest/contracts';
import { parseSync } from 'vite';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { runElectronTest } from '../../__tests__/electron/run-electron-test.js';
import { publicBuiltinCatalog, readBuiltinCatalog } from '../builtin/builtin-provider-catalog.js';
import { WorkerReplySchema, WorkerRequestSchema } from '../builtin/worker-protocol.js';
import { BuiltinWorkerHost, type WorkerState } from '../builtin/worker-host.js';

const output = mkdtempSync(join(tmpdir(), 'lt-worker-'));
const directory = join(output, 'builtin-worker');
beforeAll(() => {
  const script = fileURLToPath(
    new URL('../../../../../../scripts/bundle-acp-adapters.mjs', import.meta.url),
  );
  execFileSync(process.execPath, [script, output], { encoding: 'utf8' });
}, 45_000);
afterAll(() => rmSync(output, { recursive: true, force: true }));

it('单文件 Worker 沿用厂商目录，只带通过许可核对的 SDK', () => {
  const files = readdirSync(directory);
  expect(files.sort()).toEqual([
    'THIRD_PARTY_NOTICES.txt',
    'provider-catalog.json',
    'worker-entry.mjs',
  ]);
  const size = files.reduce((sum, file) => sum + statSync(join(directory, file)).size, 0);
  const notices = readFileSync(join(directory, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
  const packages = notices.split('='.repeat(72)).map((entry) => entry.trim().split('\n')[0]);
  console.log('Worker 字节数', size, packages);
  expect(size).toBeGreaterThan(1024);
  expect(notices).not.toMatch(
    /\b(?:A?GPL|LGPL)|GNU (?:AFFERO |LESSER |LIBRARY )?GENERAL PUBLIC LICENSE/i,
  );
  expect(notices).not.toMatch(
    /@aws-sdk|@smithy|google-auth-library|gaxios|gcp-metadata|quickjs-wasi|Mbed TLS/i,
  );
  for (const name of [
    'pi-ai@1.9.0',
    'pi-agent-core@1.9.0',
    'openai@',
    '@anthropic-ai/sdk@',
    '@google/genai@',
    'zod@',
  ])
    expect(notices).toContain(name);
  const code = readFileSync(join(directory, 'worker-entry.mjs'), 'utf8');
  // SDK 报错文案含 import 示例，只检查真正的导入语句。
  const parsed = parseSync('worker-entry.mjs', code);
  expect(parsed.errors).toEqual([]);
  expect(parsed.module.dynamicImports).toEqual([]);
  expect(code).not.toMatch(/\brequire\s*\(/);
  const imports = parsed.module.staticImports.map((item) => item.moduleRequest.value);
  expect(imports).toContain('electron');
  for (const specifier of imports)
    expect(specifier === 'electron' || isBuiltin(specifier), specifier).toBe(true);
  const catalog = readBuiltinCatalog(join(directory, 'provider-catalog.json'));
  expect(readdirSync(output).sort()).toEqual(['acp-adapters', 'builtin-worker']);
  expect(catalog?.piVersion).toBe('1.9.0');
  if (!catalog) throw new Error('缺少厂商目录');
  expect(BuiltinProviderCatalogSchema.parse(publicBuiltinCatalog(catalog)).providers).toHaveLength(
    34,
  );
});

it('端口只接受类型匹配的负载，禁止错误回显与不安全端点', () => {
  const config = {
    provider: 'openai_compatible',
    model: 'mock',
    baseUrl: 'http://127.0.0.1:1234',
    apiKey: 'synthetic',
  };
  const message = { type: 'probe_connection', id: 1, config };
  expect(WorkerRequestSchema.parse(structuredClone(message))).toEqual(message);
  for (const invalid of [
    { apiKey: '' },
    { baseUrl: 'http://example.org' },
    { timeoutMs: 20001 },
    { env: {} },
  ])
    expect(
      WorkerRequestSchema.safeParse({ ...message, config: { ...config, ...invalid } }).success,
    ).toBe(false);
  expect(
    WorkerReplySchema.safeParse({ type: 'error', id: 1, code: 'timeout', apiKey: 'secret' })
      .success,
  ).toBe(false);
  expect(WorkerReplySchema.safeParse(message).success).toBe(false);
});

it('真实 Electron 子进程通过隔离分区探测厂商、处理超时与崩溃', async () => {
  const electron = createRequire(import.meta.url)('electron');
  await runElectronTest(electron, new URL('./builtin-worker-runner.ts', import.meta.url), {
    WORKER_BUNDLE: directory,
    OPENAI_API_KEY: 'synthetic-host-secret',
    LINETEST_WORKER_TEST: '1',
  });
}, 55_000);

const fake = vi.hoisted(() => ({ fork: vi.fn(), channel: vi.fn() }));
vi.mock('electron', () => ({
  utilityProcess: { fork: fake.fork },
  MessageChannelMain: fake.channel,
}));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function fixture() {
  vi.useFakeTimers();
  const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() });
  const port = Object.assign(new EventEmitter(), {
    postMessage: vi.fn(),
    close: vi.fn(),
    start: vi.fn(),
  });
  const port2 = {};
  fake.fork.mockReturnValue(child);
  fake.channel.mockImplementation(function () {
    return { port1: port, port2 };
  });
  const states: WorkerState[] = [];
  const host = new BuiltinWorkerHost({ onStateChange: (state) => states.push(state) });
  const start = host.start();
  expect(child.postMessage).toHaveBeenCalledWith(null, [port2]);
  const reply = (data: unknown) => port.emit('message', { data });
  const pong = (id: number) =>
    reply({
      type: 'pong',
      id,
      cleanEnv: true,
      piAiVersion: '1.9.0',
      netFetchAvailable: true,
      agentCoreAvailable: true,
      providers: ['google'],
    });
  return { host, start, child, port, states, reply, pong };
}

it('握手超时只回收一次，fork 不继承环境和凭据', async () => {
  const { start, child, port, states } = fixture();
  expect(fake.fork).toHaveBeenCalledWith(
    expect.stringMatching(/out[/\\]builtin-worker[/\\]worker-entry.mjs$/),
    [],
    expect.objectContaining({
      env: { PI_OFFLINE: '1' },
      serviceName: 'Linetest Builtin Director',
      partition: 'linetest-builtin-director',
    }),
  );
  const pending = expect(start).rejects.toThrow(/超时/);
  await vi.advanceTimersByTimeAsync(10_000);
  await pending;
  child.emit('exit', 1);
  port.emit('close');
  expect(child.kill).toHaveBeenCalledOnce();
  expect(port.close).toHaveBeenCalledOnce();
  expect(states).toEqual(['starting', 'failed']);
});

it('单次请求超时不污染后继请求，退出同时拒绝所有在途请求', async () => {
  const { host, start, child, port, states, pong } = fixture();
  pong(1);
  await start;
  const expired = expect(host.ping()).rejects.toThrow(/超时/);
  await vi.advanceTimersByTimeAsync(5_000);
  await expired;
  const next = host.ping();
  pong(2);
  pong(3);
  await expect(next).resolves.toMatchObject({ id: 3 });
  const pings = [host.ping(), host.ping()];
  child.emit('exit', 9);
  port.emit('close');
  for (const pending of pings) await expect(pending).rejects.toThrow(/退出/);
  await expect(host.ping()).rejects.toThrow(/未就绪/);
  expect(states).toEqual(['starting', 'ready', 'failed']);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([true, false])('关闭等待进程退出，只有逾期才强杀，主动退出 %s', async (exit) => {
  const { host, start, child, port, states, pong, reply } = fixture();
  const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
  Object.assign(child, { pid: 1234 });
  pong(1);
  await start;
  const pending = expect(host.ping()).rejects.toThrow(/关闭/);
  const closing = host.dispose();
  expect(host.dispose()).toBe(closing);
  await pending;
  expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'dispose', id: 3 });
  reply({ type: 'disposed', id: 3 });
  port.emit('close');
  if (exit) child.emit('exit', 0);
  await vi.advanceTimersByTimeAsync(2_000);
  await closing;
  expect(child.kill).not.toHaveBeenCalled();
  if (exit) expect(kill).not.toHaveBeenCalled();
  else expect(kill).toHaveBeenCalledWith(1234, 'SIGKILL');
  expect(states).toEqual(['starting', 'ready', 'disposing', 'disposed']);
  expect(vi.getTimerCount()).toBe(0);
});

it('握手结果和进程退出同时到达时不能重新进入就绪态', async () => {
  const { start, child, states, pong } = fixture();
  pong(1);
  child.emit('exit', 1);
  await expect(start).rejects.toThrow();
  expect(states).toEqual(['starting', 'failed']);
});

it('畸形返回直接关闭连接，不把回显密钥交给调用方', async () => {
  const { start, reply, child } = fixture();
  reply({ id: 1, type: 'pong', apiKey: 'secret' });
  await expect(start).rejects.toThrow('内置导演返回了无效消息');
  expect(child.kill).toHaveBeenCalledOnce();
});

it('握手期间关闭，迟到的回包不能恢复就绪，也不应跳过优雅退出', async () => {
  const { host, start, child, states, pong } = fixture();
  const closing = host.dispose();
  pong(1);
  await expect(start).rejects.toThrow(/关闭/);
  child.emit('exit', 0);
  await closing;
  expect(states).toEqual(['starting', 'disposing', 'disposed']);
  expect(child.kill).not.toHaveBeenCalled();
});

it('回合、工具和流事件按方向解码，不能把主动事件当成 RPC 响应', () => {
  const rpc = { id: 1, turnId: 'turn' };
  for (const message of [
    { ...rpc, type: 'start_turn', prompt: '开始' },
    { ...rpc, type: 'cancel_turn' },
    { ...rpc, type: 'steer_turn', text: '调整' },
    { ...rpc, type: 'tool_result', callId: 'call', isError: false, result: { ok: true } },
  ]) {
    expect(WorkerRequestSchema.parse(message)).toEqual(message);
    expect(WorkerReplySchema.safeParse(message).success).toBe(false);
  }
  for (const event of [
    { type: 'tool_call', turnId: 'turn', callId: 'call', name: 'preview_canvas', args: {} },
    { type: 'stream_event', turnId: 'turn', event: 'text', delta: '完成' },
  ]) {
    expect(WorkerReplySchema.parse(event)).toEqual(event);
    expect(WorkerReplySchema.safeParse({ ...event, id: 1 }).success).toBe(false);
    expect(WorkerRequestSchema.safeParse(event).success).toBe(false);
  }
});
