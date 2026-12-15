import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { SpeechProfile } from '@linetest/contracts';
import { summarizeSpeechProfile, synthesizeWithSpeechGateway } from '../tts/speech-gateway.js';
import { McpSpeechClient } from '../tts/mcp-speech-client.js';
import { McpSpeechPool } from '../tts/mcp-speech-pool.js';
import { disposeDefaultMcpSpeechPool } from '../tts/providers/mcp-speech.js';
import { SpeechService } from '../tts/speech-service.js';
import {
  createTempDirRegistry,
  expectProcessExited,
  make16kMonoWav,
  readJsonLines,
} from './speech-recognition-fixtures.js';

const dirs = createTempDirRegistry();
const pool = new McpSpeechPool();
afterEach(() => {
  disposeDefaultMcpSpeechPool();
  pool.disposeAll();
  dirs.cleanup();
});

function fakeServer(mode = 'normal') {
  const dir = dirs.makeTempDir('lt-mcp-tts-');
  const script = join(dir, 'server.mjs');
  const log = join(dir, 'calls.jsonl');
  const wav = Buffer.from(make16kMonoWav(0.1)).toString('base64');
  writeFileSync(
    script,
    `import { appendFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const [log, mode] = process.argv.slice(2);
const record = (event, args) =>
  appendFileSync(log, JSON.stringify({ event, pid: process.pid, args }) + '\\n');
record('started');
let initialized = false;
let loaded = false;
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  const reply = (response) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...response }) + '\\n');
  if (method === 'initialize') {
    reply({ result: { protocolVersion: '2024-11-05', capabilities: { tools: {} },
      serverInfo: { name: 'fake-voice', version: '1' } } });
    return;
  }
  if (method === 'notifications/initialized') initialized = true;
  if (method !== 'tools/call') return;
  if (!initialized) return reply({ error: { code: -32600, message: '未握手' } });
  const { name, arguments: args } = params;
  record(name, args);
  if (name === 'voice_status') {
    if (mode === 'missing') return reply({ error: { code: -32601, message: '未知工具' } });
    return reply({ result: { structuredContent: { model_loaded: loaded, speaker: 'fixture' } } });
  }
  if (name === 'unload_voice_model') {
    if (mode === 'missing') return reply({ result: { isError: true, content: [] } });
    if (mode === 'hang') return;
    const unloaded = loaded;
    loaded = false;
    return reply({ result: { content: [{ type: 'text', text: JSON.stringify({ unloaded }) }] } });
  }
  loaded = true;
  if (mode === 'outside') return reply({ result: { structuredContent: { audio_path: log } } });
  writeFileSync(args.output_path, Buffer.from('${wav}', 'base64'));
  const result = { structuredContent: { audio_path: args.output_path, subtitle_cues: [],
    sentences: [{ text: args.text, start: 0, end: 0.1 }] } };
  if (args.text === '慢句') setTimeout(() => reply({ result }), 150);
  else reply({ result });
});`,
  );
  const config = {
    command: process.execPath,
    args: [script, log, mode],
    toolName: 'generate_voiceover',
  };
  const profile: SpeechProfile = {
    id: 'fixture',
    name: '测试配音',
    driver: 'mcp_speech',
    enabled: true,
    extra: config,
  };
  const events = () => readJsonLines(log);
  return { config, profile, events, names: () => events().map(({ event }) => event) };
}

it('独立网关按句切换音色和语气时只启动一次，空扩展字段不进入默认工具签名', async () => {
  const { profile, events, names } = fakeServer();
  const extra = { ...profile.extra, instruct: '  温柔 ', speaker: 'A', mode: 'CustomVoice' };
  await synthesizeWithSpeechGateway({ text: '甲', profile: { ...profile, extra }, voice: 'a' });
  await synthesizeWithSpeechGateway({
    text: '乙',
    voice: 'b',
    profile: {
      ...profile,
      extra: {
        ...profile.extra,
        referenceAudio: '/fixture.wav',
        referenceText: '你好',
        mode: 'Base',
      },
    },
  });
  await synthesizeWithSpeechGateway({
    text: '丙',
    profile: { ...profile, extra: { ...profile.extra, instruct: '  ' } },
  });
  expect(names()).toEqual([
    'started',
    'generate_voiceover',
    'generate_voiceover',
    'generate_voiceover',
  ]);
  const [, first, second, third] = events();
  expect(first?.args).toMatchObject({
    text: '甲',
    voice: 'a',
    instruct: '温柔',
    speaker: 'A',
    mode: 'CustomVoice',
  });
  expect(second?.args).toMatchObject({
    text: '乙',
    voice: 'b',
    mode: 'Base',
    reference_audio: '/fixture.wav',
    reference_text: '你好',
  });
  expect(third?.args).toEqual({
    text: '丙',
    output_path: expect.any(String),
    subtitles: false,
    processing: 'clarity',
    language: 'Chinese',
  });
  for (const { args } of events().slice(1)) {
    const path = (args as { output_path: string }).output_path;
    expect(existsSync(path)).toBe(false);
  }
});

it('宿主试听和旁白共用连接，切换请求音色不重启', async () => {
  const { profile, names } = fakeServer();
  const service = new SpeechService({
    config: () => ({ speechProfiles: [profile], activeSpeechProfileId: profile.id }),
    shutdown: new AbortController().signal,
  });
  try {
    await service.previewProfile(profile.id, '试听');
    await synthesizeWithSpeechGateway({ profile, text: '旁白', voice: 'b' }, service.gateway());
    expect(names()).toEqual(['started', 'generate_voiceover', 'generate_voiceover']);
  } finally {
    service.disposeMcpClient();
  }
});

it('离线配音摘要保留模型标识，继续遮蔽凭据并排除参考音频路径', () => {
  const profile: SpeechProfile = {
    id: 'local',
    driver: 'local_model',
    enabled: true,
    name: '本地配音',
    localModelId: 'voice-id',
    apiKey: 'synthetic-key',
    extra: { referenceAudio: '/private/ref.wav', token: 'hidden-value' },
  };
  expect(summarizeSpeechProfile(profile).localModelId).toBe('voice-id');
  const summary = summarizeSpeechProfile({
    ...profile,
    localModelId: 'voice-synthetic-key-hidden-value',
  });
  expect(summary.localModelId).toBe('voice-[已隐藏]-[已隐藏]');
  expect(JSON.stringify(summary)).not.toMatch(/synthetic-key|hidden-value|ref\.wav/u);
});

it('连续三句复用一个进程，逐句重设参数并保留无 SRT 时的句段时间', async () => {
  const { config, events, names } = fakeServer();
  for (const [text, voice, instruct] of [
    ['甲', 'A', '开心'],
    ['乙', 'B', '严肃'],
    ['丙', 'A', '平静'],
  ] as const) {
    const result = await pool.synthesize(text, { ...config, voice, instruct, seed: 0 });
    expect(result.words).toEqual([{ id: 'mcp-0', text, startTick: 0, endTick: 6_000 }]);
  }
  expect(names()).toEqual([
    'started',
    'generate_voiceover',
    'generate_voiceover',
    'generate_voiceover',
  ]);
  expect(
    events()
      .slice(1)
      .map(({ args }) => args),
  ).toMatchObject([
    { text: '甲', voice: 'A', instruct: '开心', seed: 0 },
    { text: '乙', voice: 'B', instruct: '严肃', seed: 0 },
    { text: '丙', voice: 'A', instruct: '平静', seed: 0 },
  ]);
});

it('取消排队中的句子立即返回，不中止上句或向服务端提交已取消的台词', async () => {
  const { config, names } = fakeServer();
  const controller = new AbortController();
  const order: string[] = [];
  const first = pool.synthesize('慢句', config).then(() => order.push('完成'));
  const second = pool
    .synthesize('排队', config, controller.signal)
    .catch((error: Error) => order.push(error.message));
  controller.abort();
  await Promise.all([first, second]);
  expect(order).toEqual(['语音合成已取消', '完成']);
  expect(names()).toEqual(['started', 'generate_voiceover']);
});

it('不允许服务端通过 audio_path 要求宿主读取本次输出目录以外的文件', async () => {
  const { config } = fakeServer('outside');
  await expect(pool.synthesize('甲', config)).rejects.toThrow('输出目录');
});

it('状态和卸载作用于对应的模型进程，释放结果以服务端为准', async () => {
  const { config, names } = fakeServer();
  const other = { ...config, toolName: 'other' };
  expect(await pool.unload(config)).toBe(false);
  expect(names()).toEqual([]);
  expect(await pool.voiceStatus(config)).toEqual({ model_loaded: false, speaker: 'fixture' });
  await pool.synthesize('甲', config);
  await pool.synthesize('乙', other);
  expect(await pool.voiceStatus(config)).toMatchObject({ model_loaded: true });
  expect(await pool.unload({ ...config, voice: 'B' })).toBe(true);
  expect(await pool.unload(config)).toBe(false);
  expect(await pool.voiceStatus(config)).toMatchObject({ model_loaded: false });
  expect(await pool.voiceStatus(other)).toMatchObject({ model_loaded: true });
  expect(await pool.unload()).toBe(true);
  expect(await pool.voiceStatus(other)).toMatchObject({ model_loaded: false });
  expect(names().filter((event) => event === 'started')).toHaveLength(2);
});

it('管理工具缺失时兼容 JSON-RPC 和 MCP 两种失败响应，后续照常合成', async () => {
  const { config, names } = fakeServer('missing');
  const client = new McpSpeechClient(config);
  try {
    expect(await client.voiceStatus()).toBeNull();
    expect(await client.unloadModel()).toBe(false);
    expect((await client.synthesize('可用')).wav.length).toBeGreaterThan(44);
    expect(names()).toEqual([
      'started',
      'voice_status',
      'unload_voice_model',
      'generate_voiceover',
    ]);
  } finally {
    client.dispose();
  }
});

it('只在排队和在途合成全部结束后开始计时，先卸载模型再退出进程', async () => {
  const { config, events, names } = fakeServer();
  const short = new McpSpeechPool(35);
  try {
    await short.synthesize('首句', config);
    await Promise.all([short.synthesize('慢句', config), short.synthesize('末句', config)]);
    await expectProcessExited(events()[0]?.pid);
    expect(names()).toEqual([
      'started',
      'generate_voiceover',
      'generate_voiceover',
      'generate_voiceover',
      'unload_voice_model',
    ]);
    await short.synthesize('新句', config);
    expect(names().slice(-2)).toEqual(['started', 'generate_voiceover']);
  } finally {
    short.disposeAll();
  }
});

it('空闲卸载悬挂时只等待五秒，期间新请求继续使用原进程', async () => {
  const { config, names, events } = fakeServer('hang');
  const short = new McpSpeechPool(100);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await short.synthesize('甲', config);
    await vi.advanceTimersByTimeAsync(100);
    await vi.waitFor(() => expect(names().at(-1)).toBe('unload_voice_model'));
    const next = short.synthesize('乙', config);
    await vi.advanceTimersByTimeAsync(5_000);
    await next;
    expect(names()).toEqual([
      'started',
      'generate_voiceover',
      'unload_voice_model',
      'generate_voiceover',
    ]);
    await vi.advanceTimersByTimeAsync(100);
    await vi.waitFor(() => expect(names().at(-1)).toBe('unload_voice_model'));
    await vi.advanceTimersByTimeAsync(5_000);
    vi.useRealTimers();
    await expectProcessExited(events()[0]?.pid);
  } finally {
    vi.useRealTimers();
    short.disposeAll();
  }
});

it('释放时中止队列，新连接不受旧请求的清理影响', async () => {
  const { config, events, names } = fakeServer('hang');
  await pool.synthesize('甲', config);
  const pending = pool.unload();
  await vi.waitFor(() => expect(names().at(-1)).toBe('unload_voice_model'));
  const queued = pool.synthesize('不应执行', config);
  pool.disposeAll();
  const next = pool.synthesize('新句', config);
  await expect(queued).rejects.toThrow('已关闭');
  expect(await pending).toBe(false);
  await next;
  await expectProcessExited(events()[0]?.pid);
  expect(names()).toEqual([
    'started',
    'generate_voiceover',
    'unload_voice_model',
    'started',
    'generate_voiceover',
  ]);
});

it('优先使用宿主注入的合成器，离线配音依赖同样传给旁白网关', async () => {
  const { profile, names } = fakeServer();
  const mcpSynthesizer = vi.fn(async () => ({ wav: make16kMonoWav() }));
  const localModelSynthesizer = vi.fn(async () => ({ wav: make16kMonoWav() }));
  const service = new SpeechService({
    config: () => ({ speechProfiles: [profile], activeSpeechProfileId: profile.id }),
    shutdown: new AbortController().signal,
    speechGateway: { mcpSynthesizer },
    localModelSynthesizer,
  });
  try {
    await service.previewProfile(profile.id, '试听');
    expect(mcpSynthesizer).toHaveBeenCalledOnce();
    expect(names()).toEqual([]);
    const narration = service.narrationOptions({}, new AbortController().signal);
    expect(narration.options.gateway?.localModelSynthesizer).toBe(localModelSynthesizer);
  } finally {
    service.disposeMcpClient();
  }
});
