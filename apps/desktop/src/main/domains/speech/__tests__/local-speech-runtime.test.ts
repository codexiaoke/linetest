import { nodeExecutable } from '../../../__tests__/fixtures/node-executable.js';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  LocalSpeechWorkerClient,
  probeSpeechRuntime,
  resolveSpeechRuntimeBinary,
} from '../local-runtime/index.js';

let directory: string;
let client: LocalSpeechWorkerClient;
let binary: string;
let log: string;
const operations = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
const pid = () => Number(operations()[0]);
const running = (id: number) => {
  try {
    process.kill(id, 0);
    return true;
  } catch {
    return false;
  }
};

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'lt-speech-worker-'));
  log = join(directory, 'events');
  binary = nodeExecutable(directory, 'linetest-speech-worker');
  // 测试进程写下 PID、请求顺序和重叠情况，阻塞时连 shutdown 也无法处理。
  writeFileSync(
    binary,
    `#!${process.execPath}
const fs = require('node:fs');
const record = value => fs.appendFileSync(${JSON.stringify(log)}, value+'\\n');
if (process.argv[2]) {
  console.log(JSON.stringify({protocol:'linetest-speech-worker/1',version:'2.0.4',gplFree:true}));
  process.exit(0);
}
record(process.pid);
let busy = false;
require('node:readline').createInterface({input:process.stdin}).on('line', q=>{
  const {id,op,wavPath,outputWavPath,architecture,tts} = JSON.parse(q);
  if (busy && !['unload','shutdown'].includes(op)) record('overlap');
  busy = true;
  record(op);
  if (wavPath === 'block') while(true) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);
  const ok = wavPath !== 'bad';
  if (op.startsWith('load') && !architecture) throw Error('missing settings');
  if (op === 'synthesize' && !tts) throw Error('missing tts');
  setTimeout(()=>{
    busy = false;
    console.log(JSON.stringify({ok,id,loaded:{asr:null,tts:null},segments:[],durationMs:100,
       outputWavPath, numSpeakers:1,sampleRate:24000,error:'private'}));
    if(op==='shutdown') process.exit(0);
  },10);
});
`,
    { mode: 0o700 },
  );
  client = new LocalSpeechWorkerClient({ runtimeDir: directory });
});

afterEach(async () => {
  await client.dispose();
  rmSync(directory, { recursive: true, force: true });
});

it('探测协议与许可，失败时不泄露输出', async () => {
  expect(resolveSpeechRuntimeBinary(directory)).toBe(binary);
  expect(await probeSpeechRuntime(directory)).toEqual({
    available: true,
    binaryPath: binary,
    version: '2.0.4',
  });
  writeFileSync(binary, readFileSync(binary, 'utf8').replace('gplFree:true', 'gplFree:false'));
  expect(await probeSpeechRuntime(directory)).toEqual({ available: false });
  // 指定宿主目录缺失时不得回退到环境变量或外部目录。
  const prev = process.env.LINETEST_SPEECH_RUNTIME_DIR;
  process.env.LINETEST_SPEECH_RUNTIME_DIR = directory;
  try {
    expect(resolveSpeechRuntimeBinary(join(directory, 'missing'))).toBeUndefined();
  } finally {
    if (prev === undefined) delete process.env.LINETEST_SPEECH_RUNTIME_DIR;
    else process.env.LINETEST_SPEECH_RUNTIME_DIR = prev;
  }
});

it('懒启动后串行复用，按协议区分预加载与单请求加载', async () => {
  expect(operations()).toEqual([]);
  const tts = { architecture: 'vits', model: 'm', tokens: 't' } as const;
  const results = await Promise.all([
    client.ping(),
    client.loadAsr({ architecture: 'paraformer', model: 'm', tokens: 't' }),
    client.loadTts(tts),
  ]);
  expect(results[0].loaded.asr).toBeNull();
  expect(results[2].sampleRate).toBe(24000);
  await client.synthesize({ tts, text: '你好', outputWavPath: 'out.wav' });
  await client.unload('tts');
  await expect(client.transcribe({ wavPath: 'bad' })).rejects.toThrow('本地语音工作器执行失败');
  await client.ping();
  expect(operations().slice(1)).toEqual([
    'ping',
    'load_asr',
    'load_tts',
    'synthesize',
    'unload',
    'transcribe',
    'ping',
  ]);
  const id = pid();
  await client.dispose();
  expect(operations().slice(-2)).toEqual(['unload', 'shutdown']);
  expect(running(id)).toBe(false);
});

it('缺省空闲期为五分钟，到期卸载并在下次调用重启', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await client.ping();
    const id = pid();
    await vi.advanceTimersByTimeAsync(299999);
    expect(operations()).toEqual([String(id), 'ping']);
    await vi.advanceTimersByTimeAsync(1);
    await client.ping();
    expect(operations().slice(2, 4)).toEqual(['unload', 'shutdown']);
    expect(running(id)).toBe(false);
    expect(Number(operations()[4])).not.toBe(id);
  } finally {
    vi.useRealTimers();
  }
});

it('排队取消不影响在途推理，强杀在途推理后自动重连', async () => {
  const active = new AbortController();
  const queued = new AbortController();
  const task = client.transcribe({ wavPath: 'block' }, active.signal);
  await vi.waitFor(() => expect(operations()).toContain('transcribe'), { timeout: 5000 });
  const waiting = client.ping(queued.signal);
  queued.abort('private');
  await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
  expect(running(pid())).toBe(true);
  const next = client.ping();
  active.abort('private');
  await expect(task).rejects.toMatchObject({ name: 'AbortError', message: '本地语音请求已中止' });
  await next;
  expect(running(pid())).toBe(false);
  expect(operations()).toHaveLength(4);
});

it('超时强杀后恢复，宿主退出等待卡死的进程真正结束', async () => {
  const host = new AbortController();
  client = new LocalSpeechWorkerClient({
    binaryPath: binary,
    shutdown: host.signal,
    requestTimeoutMs: 600,
    shutdownTimeoutMs: 50,
  });
  await expect(client.transcribe({ wavPath: 'block' })).rejects.toMatchObject({
    name: 'AbortError',
  });
  await client.ping();
  const stuck = client.transcribe({ wavPath: 'block' });
  const pending = client.ping();
  await vi.waitFor(() => expect(operations().at(-1)).toBe('transcribe'));
  const id = Number(operations()[2]);
  host.abort();
  await Promise.all(
    [stuck, pending].map((task) => expect(task).rejects.toMatchObject({ name: 'AbortError' })),
  );
  await client.dispose();
  expect(running(id)).toBe(false);
  await expect(client.ping()).rejects.toMatchObject({ name: 'AbortError' });
});
