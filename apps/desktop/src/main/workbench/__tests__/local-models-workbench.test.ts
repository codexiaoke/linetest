import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type {
  LocalModelDownloadTask,
  RecommendedLocalModel,
  WorkbenchSnapshot,
} from '@linetest/contracts';
import { acceptEdit } from '../../__tests__/fixtures/media-fixtures.js';
import { CLOUD_ASR_PRESETS, RECOMMENDED_LOCAL_MODELS } from '../../domains/speech/index.js';
import { make16kMonoWav } from '../../domains/speech/__tests__/speech-recognition-fixtures.js';
import { AppConfigStore } from '../../infra/config/config-store.js';
import * as projects from '../../infra/config/projects-directory.js';
import { WorkbenchHostController, type HostOptions } from '../workbench-controller.js';
import { addVoice, cards, opened, voice, wav } from './audio-wiring-helpers.js';

let root: string;
let config: AppConfigStore;
let host: WorkbenchHostController;
const network = vi.fn<typeof fetch>();
const id = 'asr-paraformer-zh';
const download = { type: 'download_local_model', modelId: id, acceptedLicense: true };
const file = Buffer.from('synthetic-weight');
const part = () => join(config.configDir, 'models', '.download-' + id, 'model.int8.onnx.part');

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-model-host-')));
  config = new AppConfigStore(join(root, 'config'));
  network.mockReset();
});

afterEach(async () => {
  try {
    await host?.close();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    rmSync(root, { recursive: true, force: true });
  }
});

function catalog(): RecommendedLocalModel[] {
  const original = RECOMMENDED_LOCAL_MODELS.find((m) => m.id === id);
  if (!original) throw Error('缺少 Paraformer');
  return [
    {
      ...original,
      estimatedBytes: file.length * 2,
      files: ['model.int8.onnx', 'tokens.txt'].map((relativePath) => ({
        relativePath,
        mirrors: ['https://example.test/' + relativePath],
        sizeBytes: file.length,
        sha256: createHash('sha256').update(file).digest('hex'),
        archiveFormat: 'none',
      })),
    },
  ];
}

function start(options: HostOptions = {}) {
  host = new WorkbenchHostController({
    config,
    localModelsCatalog: catalog(),
    localModelsFetch: network,
    pluginFetch: network,
    agentResolution: { bundledAdaptersDir: null },
    preflightProbes: { probeMediaEngine: () => ({ ready: true }) },
    ...options,
  });
}

function fixture(name: string, files: string[]) {
  const path = join(root, name);
  mkdirSync(path, { recursive: true });
  for (const file of files) writeFileSync(join(path, file), 'fixture');
  return path;
}

function partialDownload() {
  network.mockResolvedValueOnce(
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(file.subarray(0, 4));
        },
      }),
    ),
  );
  const states: LocalModelDownloadTask[] = [];
  host.subscribe(({ localModels }) => {
    const task = localModels.downloads[0];
    if (task) states.push(task);
  });
  return { states, pending: host.dispatch(download) };
}

it('进度来自实时广播，暂停后通过 Range 续传、校验、入库及删除', async () => {
  start();
  const { pending, states } = partialDownload();
  await vi.waitFor(() =>
    expect(states.at(-1)).toMatchObject({ status: 'downloading', receivedBytes: 4 }),
  );
  await host.dispatch({ type: 'pause_local_model_download', modelId: id });
  await pending;
  expect(states.at(-1)?.status).toBe('paused');
  expect(readFileSync(part())).toEqual(file.subarray(0, 4));
  network
    .mockResolvedValueOnce(
      new Response(file.subarray(4), {
        status: 206,
        headers: { 'Content-Range': 'bytes 4-' + (file.length - 1) + '/' + file.length },
      }),
    )
    .mockResolvedValueOnce(new Response(file));
  await host.dispatch(download);
  expect(new Headers(network.mock.calls[1]?.[1]?.headers).get('Range')).toBe('bytes=4-');
  expect(states.map((task) => task.status)).toEqual(
    expect.arrayContaining(['queued', 'verifying', 'completed']),
  );
  expect(host.getSnapshot().localModels.installed).toMatchObject([{ id, source: 'downloaded' }]);
  expect(existsSync(part())).toBe(false);
  await host.dispatch({ type: 'delete_local_model', modelId: id });
  expect(host.getSnapshot().localModels.installed).toEqual([]);
  expect(existsSync(join(config.configDir, 'models', id))).toBe(false);
});

it('关闭会保留断点，重启后取消会删除断点；在途取消也不发布模型', async () => {
  start();
  const job = partialDownload();
  await vi.waitFor(() => expect(job.states.at(-1)?.receivedBytes).toBe(4));
  await host.close();
  await job.pending;
  expect(readFileSync(part())).toEqual(file.subarray(0, 4));
  start();
  const cancel = { type: 'cancel_local_model_download', modelId: id };
  await host.dispatch(cancel);
  expect(existsSync(part())).toBe(false);
  const next = partialDownload();
  await vi.waitFor(() => expect(next.states.at(-1)?.receivedBytes).toBe(4));
  await host.dispatch(cancel);
  await next.pending;
  expect(existsSync(part())).toBe(false);
  expect(host.getSnapshot().localModels).toMatchObject({
    downloads: [{ status: 'cancelled', receivedBytes: 0 }],
    installed: [],
  });
});

it('导入 ONNX 和选择器选中的 Qwen3-TTS 目录，体检只读登记，移除保留外部文件', async () => {
  const qwen = fixture('custom-voice', ['model.safetensors']);
  mkdirSync(join(qwen, 'speech_tokenizer'));
  writeFileSync(join(qwen, 'config.json'), '{"tts_model_type":"custom_voice"}');
  const directory = fixture('paraformer', ['tokens.txt', 'model.int8.onnx']);
  const chooseLocalModelDirectory = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(directory)
    .mockResolvedValueOnce(qwen);
  start({ chooseLocalModelDirectory });
  const type = 'import_local_model_directory';
  await host.dispatch({ type });
  expect(existsSync(join(config.configDir, 'models'))).toBe(false);
  await host.dispatch({ type, capability: 'asr' });
  await host.dispatch({ type, capability: 'tts' });
  expect(chooseLocalModelDirectory).toHaveBeenCalledTimes(3);
  const snapshot = host.getSnapshot();
  const { installed } = snapshot.localModels;
  expect(installed).toMatchObject([
    { architecture: 'paraformer' },
    { architecture: 'qwen3_tts_mlx' },
  ]);
  expect(JSON.stringify(snapshot)).not.toContain(qwen);
  await host.dispatch({ type: 'run_environment_preflight' });
  expect(host.getSnapshot().preflight.localModelCount).toBe(2);
  for (const model of installed)
    await host.dispatch({ type: 'delete_local_model', modelId: model.id });
  expect(existsSync(join(qwen, 'model.safetensors'))).toBe(true);
  expect(existsSync(join(directory, 'tokens.txt'))).toBe(true);
  expect(host.getSnapshot().localModels.installed).toEqual([]);
  expect(network).not.toHaveBeenCalled();
});

it('拒绝临时目录，迁移已下载模型、切换空库且保存失败时不换库', async () => {
  const target = join(root, 'target');
  const empty = join(root, 'empty');
  const chooseModelsDirectory = vi
    .fn()
    .mockResolvedValueOnce(root)
    .mockResolvedValueOnce(target)
    .mockResolvedValue(empty);
  start({ chooseModelsDirectory });
  const type = 'choose_models_directory';
  await expect(host.dispatch({ type })).rejects.toThrow('临时目录');
  expect(config.read().modelsDirectory).toBeUndefined();
  // 临时夹具中仅让两个合成的目标模拟非临时磁盘，仍通过真实的复制和落盘流程。
  vi.spyOn(projects, 'isTemporaryLocation').mockImplementation(
    (path) => ![target, empty].includes(path),
  );
  network.mockResolvedValueOnce(new Response(file)).mockResolvedValueOnce(new Response(file));
  await host.dispatch(download);
  await host.dispatch({ type, migrateExisting: true });
  expect(config.read().modelsDirectory).toBe(target);
  expect(host.getSnapshot().localModels).toMatchObject({
    modelsDirectory: target,
    installed: [{ id }],
  });
  expect(readFileSync(join(target, id, 'model.int8.onnx'))).toEqual(file);
  vi.spyOn(config, 'write').mockImplementationOnce(() => {
    throw Error('磁盘已满');
  });
  await expect(host.dispatch({ type, migrateExisting: false })).rejects.toThrow('磁盘已满');
  expect(host.getSnapshot().localModels.modelsDirectory).toBe(target);
  expect(config.read().modelsDirectory).toBe(target);
  await host.dispatch({ type, migrateExisting: false });
  expect(config.read().modelsDirectory).toBe(empty);
  expect(host.getSnapshot().localModels).toMatchObject({ modelsDirectory: empty, installed: [] });
  expect(existsSync(join(target, id))).toBe(true);
});

it('显式复用密钥可新建、更新配音和切换云端识别，端点变更撤销授权，快照无凭据', async () => {
  const apiKey = 'synthetic-secret-1';
  const other = 'synthetic-secret-2';
  const account = {
    id: 'account',
    provider: 'openai',
    enabled: true,
    name: '测试账号',
    apiKey,
    enabledModelIds: [],
    customModels: [],
  };
  config.write({
    ...config.read(),
    speechRecognition: { driver: 'local_model', modelId: 'missing', language: 'zh' },
    voiceCloudConsent: 'a'.repeat(64),
    builtinProviders: [account, { ...account, id: 'another', apiKey: other }],
  });
  start();
  const snapshots: WorkbenchSnapshot[] = [];
  host.subscribe((s) => snapshots.push(s));
  const req = { type: 'reuse_provider_key_for_speech', providerAccountId: account.id };
  await host.dispatch({ ...req, target: 'tts' });
  const first = config.read().speechProfiles[0];
  expect(first).toMatchObject({ apiKey, driver: 'openai_compat' });
  expect(config.read().activeSpeechProfileId).toBe(first?.id);
  await host.dispatch({
    ...req,
    target: 'tts',
    profileId: first?.id,
    providerAccountId: 'another',
  });
  expect(config.read().speechProfiles).toMatchObject([{ id: first?.id, apiKey: other }]);
  await host.dispatch({ ...req, target: 'tts' });
  expect(config.read().activeSpeechProfileId).toBe(first?.id);
  await host.dispatch({ ...req, target: 'asr' });
  expect(config.read().plugins.openai_speech).toEqual({
    enabled: true,
    settings: { ...CLOUD_ASR_PRESETS.openai, apiKey },
  });
  expect(config.read().speechRecognition).toEqual({ driver: 'openai_plugin' });
  expect(config.read().voiceCloudConsent).toBeUndefined();
  expect(host.getSnapshot().speechRecognition).toMatchObject({
    configured: true,
    voiceCloud: { allowed: false },
  });
  if (process.platform !== 'win32') expect(statSync(config.path).mode & 0o777).toBe(0o600);
  expect(JSON.stringify(snapshots)).not.toContain('synthetic-secret');
  expect(network).not.toHaveBeenCalled();
});

// 跨真实 stdio 边界跑工作器协议。只替换原生推理，宿主仍负责模型解析、进程复用和资源回收。
function runtime() {
  const log = join(root, 'worker.log');
  const sample = join(root, 'sample.wav');
  writeFileSync(sample, make16kMonoWav());
  writeFileSync(
    join(root, 'linetest-speech-worker'),
    `#!${process.execPath}
const fs = require('node:fs');
if (process.argv[2] === '--version') {
  console.log(JSON.stringify({protocol:'linetest-speech-worker/1',version:'2.0.4',gplFree:true}));
  process.exit(0);
}
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const request = JSON.parse(line);
  const {id,op,outputWavPath,wavPath} = request;
  fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({...request,pid:process.pid})+'\\n');
  if(op==='shutdown') process.exit(0);
  if(op==='synthesize') fs.copyFileSync(${JSON.stringify(sample)},outputWavPath);
  if(op==='transcribe') {
    const bytes=fs.readFileSync(wavPath);
    if(bytes.readUInt32LE(24)!==16000 || bytes.readUInt16LE(22)!==1) process.exit(1);
  }
  const word={text:'你好',startMs:120,endMs:840};
  console.log(JSON.stringify({id,ok:true,sampleRate:16000,durationMs:1000,outputWavPath,segments:[{...word,words:[word]}]}));
});
`,
    { mode: 0o700 },
  );
  return () =>
    readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map(
        (
          line,
        ): {
          op: string;
          pid: number;
          outputWavPath?: string;
          wavPath?: string;
        } => JSON.parse(line),
      );
}

async function startOfflineSpeech() {
  const events = runtime();
  const prepareWav = vi.fn(async (_audio: object, path: string) => {
    writeFileSync(path, make16kMonoWav());
    return { durationTicks: 60_000 };
  });
  vi.stubGlobal('fetch', network);
  const kokoroDir = fixture('kokoro', ['model.onnx', 'tokens.txt', 'voices.bin']);
  const paraformerDir = fixture('paraformer', ['model.int8.onnx', 'tokens.txt']);
  const chooseLocalModelDirectory = vi
    .fn()
    .mockResolvedValueOnce(kokoroDir)
    .mockResolvedValueOnce(paraformerDir);
  start({ speechRuntimeDir: root, chooseLocalModelDirectory, speechRecognition: { prepareWav } });
  const type = 'import_local_model_directory';
  await host.dispatch({ type });
  await host.dispatch({ type });
  const { runtimeAvailable, runtimeVersion, installed } = host.getSnapshot().localModels;
  expect(runtimeAvailable).toBe(true);
  expect(runtimeVersion).toBe('2.0.4');
  const [tts, asr] = installed;
  if (!tts || !asr) throw Error('模型未登记');
  await host.dispatch({
    type: 'save_speech_profile',
    profile: {
      id: 'offline',
      driver: 'local_model',
      enabled: true,
      name: '离线测试',
      voice: 'zf_001',
      speed: 1.25,
      localModelId: tts.id,
      apiKey: 'secret-local-api',
      extra: { token: 'secret-token' },
    },
  });
  expect(host.getSnapshot().speechProfiles[0]).toMatchObject({
    configured: true,
    supportsTimestamps: true,
  });
  return { events, prepareWav, tts, asr };
}

it.skipIf(process.platform === 'win32')(
  '试听、导演合成、识别测试、语音指令和口播转写共用工作器，自动对齐且无网络调用',
  async () => {
    const { events, prepareWav, tts, asr } = await startOfflineSpeech();
    expect(await host.previewSpeechProfile('offline', '试听')).toMatchObject({
      mimeType: 'audio/wav',
    });
    expect(events()).toMatchObject([
      { op: 'synthesize', sid: 3, speed: 1.25, text: '试听' },
      { op: 'transcribe', asr: { architecture: 'paraformer' } },
    ]);
    expect(events()[1]?.wavPath).toBe(events()[0]?.outputWavPath);
    await host.dispatch({ type: 'create_work', directory: join(root, 'work'), title: '离线验证' });
    await addVoice(host, '你好', 0, 60000);
    await acceptEdit(host, 'speak_narration', {
      synthesize: true,
      clipIds: ['你好'],
      speed: 1.5,
    });
    const clip = voice(host, '你好');
    expect(clip.takes.find((take) => take.id === clip.activeTakeId)?.payload).toMatchObject({
      words: [{ text: '你好', startTick: 7200, endTick: 50400 }],
    });
    expect(events()[2]).toMatchObject({ op: 'synthesize', speed: 1.5, text: '你好' });
    await host.dispatch({
      type: 'save_speech_recognition',
      config: { driver: 'local_model', modelId: asr.id, language: 'zh' },
    });
    await host.dispatch({ type: 'test_speech_recognition' });
    expect(host.getSnapshot().speechRecognition).toMatchObject({
      configured: true,
      testState: { status: 'ok', message: '本地离线识别就绪' },
    });
    expect(events().at(-1)).toMatchObject({ op: 'load_asr', architecture: 'paraformer' });
    const input = {
      requestId: 'voice',
      conversationId: host.getSnapshot().session.activeConversationId,
      workId: opened(host.getSnapshot()).work.metadata.id,
      bytes: make16kMonoWav(),
    };
    await expect(host.recognizeVoice(input)).resolves.toBe('你好');
    expect(prepareWav).not.toHaveBeenCalled();
    expect(events().at(-1)).toMatchObject({ op: 'transcribe', asr: { language: 'zh' } });
    await host.dispatch({
      type: 'save_recorded_voice',
      startTick: 120000,
      wavBase64: Buffer.from(wav(1)).toString('base64'),
      autoAlign: true,
    });
    expect(prepareWav).toHaveBeenCalledOnce();
    expect(cards(host).at(-1)).toMatchObject({ summary: '对齐口播转写' });
    await host.dispatch({ type: 'delete_local_model', modelId: asr.id });
    expect(events().at(-1)).toMatchObject({ op: 'unload', kind: 'all' });
    expect(host.getSnapshot().speechRecognition).toMatchObject({
      configured: false,
      testState: { status: 'idle' },
    });
    await expect(host.recognizeVoice(input)).rejects.toThrow('请先配置');
    await host.dispatch({ type: 'test_speech_recognition' });
    expect(host.getSnapshot().speechRecognition.testState.status).toBe('error');
    await host.dispatch({ type: 'delete_local_model', modelId: tts.id });
    expect(host.getSnapshot().speechProfiles[0]?.configured).toBe(false);
    await host.close();
    expect(events().at(-1)?.op).toBe('shutdown');
    expect(new Set(events().map((e) => e.pid)).size).toBe(1);
    for (const { outputWavPath, wavPath } of events()) {
      if (outputWavPath) expect(existsSync(outputWavPath)).toBe(false);
      if (wavPath) expect(existsSync(wavPath)).toBe(false);
    }
    expect(JSON.stringify(events())).not.toContain('secret-');
    expect(JSON.stringify(host.getSnapshot())).not.toContain('secret-');
    expect(network).not.toHaveBeenCalled();
  },
);
