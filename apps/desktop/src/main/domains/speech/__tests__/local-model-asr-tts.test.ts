import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { RecognitionTranscriptSchema, type SpeechProfile } from '@linetest/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LocalSpeechWorkerClient } from '../local-runtime/index.js';
import { LocalModelManager, detectLocalModel } from '../models/index.js';
import { transcribeWithLocalModel } from '../recognition/local-model-asr.js';
import { createLocalModelSpeechProvider } from '../tts/providers/local-model.js';
import { pcm16ToWav, synthesizeWithSpeechGateway } from '../tts/speech-gateway.js';

let root: string;
let models: LocalModelManager;
let modelId: string;
let wavPath: string;
let profile: SpeechProfile;
const wav = Buffer.from(pcm16ToWav(Buffer.alloc(4800), 24000));
const transcribe = vi.fn<LocalSpeechWorkerClient['transcribe']>();
const synthesize = vi.fn<LocalSpeechWorkerClient['synthesize']>();
const ctx = { fetchImpl: vi.fn<typeof fetch>(), deps: {} };

function directory(name: string, files: string[]) {
  const path = join(root, name);
  mkdirSync(path, { recursive: true });
  for (const file of files) writeFileSync(join(path, file), 'synthetic');
  return path;
}
const request = (voice = '') => ({ profile, voice, text: '你好', speed: 1.2, requestSpeed: 1.2 });
const segment = {
  text: '你好',
  startMs: 0,
  endMs: 100,
  words: [
    { text: '你', startMs: 0, endMs: 52 },
    { text: '好', startMs: 52, endMs: 100 },
  ],
};

beforeEach(async () => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-asr-tts-')));
  models = new LocalModelManager({ modelsDirectory: join(root, 'library') });
  modelId = (
    await models.importLocalDirectory(
      directory('sense-voice', ['model.int8.onnx', 'tokens.txt', 'silero_vad.onnx']),
    )
  ).id;
  const kokoro = await models.importLocalDirectory(
    directory('kokoro', ['model.onnx', 'tokens.txt', 'voices.bin', 'lexicon-zh.txt']),
  );
  profile = {
    id: 'p',
    name: '本地配音',
    enabled: true,
    driver: 'local_model',
    localModelId: kokoro.id,
    voice: 'zf_001',
  };
  wavPath = join(root, 'input.wav');
  writeFileSync(wavPath, wav);
  transcribe.mockReset().mockResolvedValue({ durationMs: 100, segments: [segment] });
  synthesize.mockReset().mockImplementation(async ({ outputWavPath }) => {
    writeFileSync(outputWavPath, wav);
    return { durationMs: 100, sampleRate: 24000, outputWavPath };
  });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('毫秒按绝对时间换算，词与句段排序并裁剪到有效区间', async () => {
  transcribe.mockResolvedValueOnce({
    durationMs: 101,
    segments: [
      { text: '尾', startMs: 98, endMs: 200, words: [{ text: '尾', startMs: 95, endMs: 130 }] },
      {
        text: '头',
        startMs: -1,
        endMs: 100,
        words: [
          { text: '乙', startMs: 13, endMs: 102 },
          { text: '甲', startMs: -2, endMs: 15 },
          { text: '重叠', startMs: 1, endMs: 8 },
          { text: '空', startMs: 42, endMs: 42 },
        ],
      },
      { text: '超出', startMs: 110, endMs: 140, words: [] },
    ],
  });
  const signal = new AbortController().signal;
  const result = await transcribeWithLocalModel({
    models,
    worker: { transcribe },
    modelId,
    wavPath,
    language: 'zh',
    signal,
  });
  expect(RecognitionTranscriptSchema.parse(result)).toEqual(result);
  expect(result.durationTicks).toBe(6060);
  expect(result.segments).toEqual([
    {
      text: '头',
      startTick: 0,
      endTick: 6000,
      words: [
        { text: '甲', startTick: 0, endTick: 900 },
        { text: '乙', startTick: 900, endTick: 6000 },
      ],
    },
    {
      text: '尾',
      startTick: 6000,
      endTick: 6060,
      words: [{ text: '尾', startTick: 6000, endTick: 6060 }],
    },
  ]);
  expect(transcribe).toHaveBeenCalledWith(
    {
      wavPath,
      asr: {
        architecture: 'sensevoice',
        tokens: join(root, 'sense-voice/tokens.txt'),
        model: join(root, 'sense-voice/model.int8.onnx'),
        language: 'zh',
        vadModel: join(root, 'sense-voice/silero_vad.onnx'),
      },
    },
    signal,
  );
});

it('空模型选择不回退，拒绝跨能力调用，静音不捏造时间戳', async () => {
  const input = { models, worker: { transcribe }, wavPath };
  await expect(transcribeWithLocalModel({ ...input, modelId: '' })).rejects.toThrow('请选择');
  await expect(
    transcribeWithLocalModel({ ...input, modelId: profile.localModelId ?? '' }),
  ).rejects.toThrow('不支持');
  expect(transcribe).not.toHaveBeenCalled();
  transcribe.mockResolvedValueOnce({ durationMs: 100, segments: [] });
  expect((await transcribeWithLocalModel({ ...input, modelId })).segments).toEqual([]);
});

it('按真实音色表发送整数 sid，用本地识别补齐词级时间并回收临时 WAV', async () => {
  const provider = createLocalModelSpeechProvider({
    models,
    worker: { synthesize },
    alignWithLocalAsr: async (path, signal) => {
      expect(existsSync(path)).toBe(true);
      return transcribeWithLocalModel({
        models,
        worker: { transcribe },
        modelId,
        wavPath: path,
        signal,
      });
    },
  });
  expect(provider.isConfigured(profile)).toBe(true);
  expect(provider.isConfigured({ ...profile, localModelId: modelId })).toBe(false);
  expect(provider.endpointOrigin(profile)).toBeUndefined();
  const result = await provider.synthesize(request(), ctx);
  expect(result.wav).toEqual(wav);
  expect(result.words).toEqual([
    { id: 'asr-0', text: '你', startTick: 0, endTick: 3120 },
    { id: 'asr-1', text: '好', startTick: 3120, endTick: 6000 },
  ]);
  const input = synthesize.mock.calls[0]?.[0];
  expect(input).toMatchObject({
    text: '你好',
    speed: 1.2,
    sid: 3,
    tts: {
      architecture: 'kokoro',
      voices: join(root, 'kokoro/voices.bin'),
      lexicon: join(root, 'kokoro/lexicon-zh.txt'),
    },
  });
  expect(transcribe.mock.calls[0]?.[0].wavPath).toBe(input?.outputWavPath);
  expect(existsSync(dirname(input?.outputWavPath ?? ''))).toBe(false);
  expect(ctx.fetchImpl).not.toHaveBeenCalled();
});

it('对齐失败保留 WAV，合成失败或用户取消也清理临时文件', async () => {
  const provider = createLocalModelSpeechProvider({
    models,
    worker: { synthesize },
    alignWithLocalAsr: async () => {
      throw new Error('离线识别失败');
    },
  });
  expect(await provider.synthesize(request('58'), ctx)).toEqual({ wav });
  expect(synthesize.mock.calls[0]?.[0].sid).toBe(58);
  await expect(provider.synthesize(request('unknown'), ctx)).rejects.toThrow('音色');
  synthesize.mockRejectedValueOnce(new Error('失败'));
  await expect(provider.synthesize(request(), ctx)).rejects.toThrow('失败');
  const stop = new AbortController();
  const cancel = createLocalModelSpeechProvider({
    models,
    worker: { synthesize },
    alignWithLocalAsr: async () => {
      stop.abort();
      return [];
    },
  });
  await expect(cancel.synthesize({ ...request(), signal: stop.signal }, ctx)).rejects.toMatchObject(
    { name: 'AbortError' },
  );
  for (const [input] of synthesize.mock.calls)
    expect(existsSync(dirname(input.outputWavPath))).toBe(false);
});

it('ZipVoice 要求主进程私有参考音频和对应原文，MLX 不走 ONNX 工作器', async () => {
  const zip = await models.importLocalDirectory(
    directory('zipvoice', ['encoder.onnx', 'decoder.onnx', 'tokens.txt', 'vocos_24khz.onnx']),
  );
  const provider = createLocalModelSpeechProvider({ models, worker: { synthesize } });
  profile = { ...profile, localModelId: zip.id, voice: '0' };
  await expect(provider.synthesize(request(), ctx)).rejects.toThrow('参考 WAV');
  profile.extra = { refAudioPath: wavPath, refText: '参考原文' };
  await provider.synthesize(request(), ctx);
  expect(synthesize.mock.calls[0]?.[0]).toMatchObject({
    tts: { architecture: 'zipvoice' },
    refAudioPath: wavPath,
    refText: '参考原文',
  });
  const base = directory('base', ['model.safetensors']);
  mkdirSync(join(base, 'speech_tokenizer'));
  writeFileSync(join(base, 'config.json'), '{"tts_model_type":"base"}');
  profile.localModelId = (await models.importLocalDirectory(base)).id;
  await expect(provider.synthesize(request(), ctx)).rejects.toThrow('MLX');
  expect(synthesize).toHaveBeenCalledTimes(1);
});

it('原生适配层支持 VITS，但当前共享契约禁止把 VITS 冒充其他模型登记', async () => {
  const source = directory('vits', ['model.onnx', 'tokens.txt']);
  await expect(models.importLocalDirectory(source)).rejects.toThrow('VITS');
  const provider = createLocalModelSpeechProvider({
    models: { resolveInstalledModel: () => detectLocalModel(source) },
    worker: { synthesize },
  });
  await provider.synthesize(request('1'), ctx);
  expect(synthesize.mock.calls[0]?.[0]).toMatchObject({ sid: 1, tts: { architecture: 'vits' } });
});

it('网关未接通时直接拒绝，注入后只传离线字段和参考录音，不交出凭据', async () => {
  const localModelSynthesizer = vi.fn(async () => ({ wav }));
  const input = {
    text: '测试',
    speed: 1.25,
    profile: {
      ...profile,
      apiKey: 'forbidden',
      headers: { authorization: 'private' },
      language: 'zh',
      extra: { token: 'hidden', refAudioPath: wavPath, refText: '参考原文' },
    },
  };
  await expect(synthesizeWithSpeechGateway(input)).rejects.toThrow('本地离线配音引擎未就绪');
  await synthesizeWithSpeechGateway(input, { localModelSynthesizer, fetch: ctx.fetchImpl });
  expect(localModelSynthesizer).toHaveBeenCalledExactlyOnceWith({
    modelId: profile.localModelId,
    text: input.text,
    voice: profile.voice,
    speed: 1.25,
    language: 'zh',
    signal: undefined,
    refAudioPath: wavPath,
    refText: '参考原文',
  });
  expect(ctx.fetchImpl).not.toHaveBeenCalled();
});
