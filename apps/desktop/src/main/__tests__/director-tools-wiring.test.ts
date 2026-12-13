import {
  SceneBranches,
  SceneSource,
  PreviewBranches,
  BatchNarration,
  SingleNarration,
  AutoEditBranches,
} from '@linetest/contracts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { hashFileHandle } from '../asset-ingest.js';
import * as analysisImages from '../asset-analysis-images.js';
import * as analysisMedia from '../media-analysis/index.js';
import * as composition from '../media-analysis/shot-composition.js';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, expect, it, vi } from 'vitest';
import type { OffscreenControls } from '../../offscreen/protocol.js';
import {
  ClipSchema,
  SpeechProfileSchema,
  VideoToolSchemas,
  WorkDocumentSchema,
  type AppConfig,
  type Clip,
  type Take,
  type VideoToolName,
  type WorkCommand,
} from '@linetest/contracts';
import { buildCompactMcpToolResult } from '../../acp-bridge/compact-tools.js';
import {
  expectReaped,
  fixtureComposition,
  fakeAnalysisBinary,
  analysisGate,
  makeAnalysisVideo,
  testFfmpeg,
} from './asset-analysis-fixtures.js';
import { reviewVersion, applyFixture, tone } from './media-fixtures.js';
import { narrationPcm } from '../wav.js';
import { parseJpegDimensions } from '../media-analysis/keyframe-extractor.js';
import { SpeechRecognitionService } from '../speech-recognition.js';
import * as voiceExtract from '../voice-extract.js';
import { exportWorkToMp4 } from '../media-exporter.js';
import { synthesizeBgmPreset } from '../bgm-synth.js';
import { AppConfigStore } from '../config-store.js';
import { OffscreenFrameInspector, type FrameRasterizer } from '../offscreen-renderer.js';
import { synthesizeSfxPreset } from '../sfx-synth.js';
import { WorkbenchHostController } from '../workbench-controller.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, mkdtemp: vi.fn(fs.mkdtemp) };
});

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, openSync: vi.fn(fs.openSync) };
});

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQMHAAAAEEAJGibWOuAAAAAElFTkSuQmCC',
  'base64',
);
const tokenSecrets = [
  'private-key-123',
  'private-token-123',
  'private-header-123',
  'private-route',
  'private-query',
];
const speechProfile = SpeechProfileSchema.parse({
  id: 'cloud-tts',
  driver: 'custom_http',
  baseUrl: 'https://speech.example.test/private-route?token=private-query',
  apiKey: tokenSecrets[0],
  accessToken: tokenSecrets[1],
  headers: { 'X-Private': tokenSecrets[2] },
  name: '配音 private-other-token',
});
const primitive = {
  kind: 'primitive_scene',
  objects: [{ kind: 'callout_card', id: 'note', title: '待审画面', body: '核查竖屏安全区' }],
  actions: [],
};
const baseRasterizer = () => {
  const capture = vi.fn<FrameRasterizer['capture']>().mockResolvedValue(png);
  const surface = vi.fn();
  const callPage: NonNullable<FrameRasterizer['callPage']> = async <
    Method extends keyof OffscreenControls,
  >(
    method: Method,
    ...args: Parameters<OffscreenControls[Method]>
  ): Promise<Awaited<ReturnType<OffscreenControls[Method]>>> => {
    if (method === 'measureHtmlLayout')
      return { nodes: [], overflow: [] } as Awaited<ReturnType<OffscreenControls[Method]>>;
    if (method !== 'renderSurfaceFrame') throw Error('意外的表面渲染调用 ' + method);
    surface(...args);
    // 测试替换光栅化边界，生产离屏管线仍编译暂存源并求值布局。
    return `data:image/png;base64,${png.toString('base64')}` as Awaited<
      ReturnType<OffscreenControls[Method]>
    >;
  };
  return {
    capture,
    surface,
    inspector: new OffscreenFrameInspector(() => ({ capture, callPage, dispose() {} })),
  };
};

const wave = (sample = 0, seconds = 2) => {
  const size = Math.round(8_000 * seconds) * 2;
  const wav = Buffer.alloc(44 + size);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8_000, 24);
  wav.writeUInt32LE(16_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(size, 40);
  wav.writeInt16LE(sample, 44);
  return Buffer.concat([wav, Buffer.from('ignored-tail')]);
};

const fixtures: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of fixtures.splice(0).reverse()) await close();
});

function mockComposition() {
  const compose = vi
    .spyOn(composition, 'analyzeShotComposition')
    .mockImplementation(fixtureComposition);
  fixtures.push(async () => {
    compose.mockRestore();
  });
}

/** 合成 ACP 握手开放真实宿主工具套接字，生产端口负责权限、参数校验、卡片和落盘。 */
async function openWork(
  mode: AppConfig['agentPermissionMode'] = 'approval_required',
  options: Pick<
    ConstructorParameters<typeof WorkbenchHostController>[0] & object,
    'ensureVideoProxy' | 'hashFileHandle' | 'exportWork'
  > = {},
  images = true,
) {
  const root = mkdtempSync(join(tmpdir(), 'lt-director-'));
  const directory = join(root, 'work');
  const endpoint = join(root, 'bridge.json');
  const script = join(root, 'director-agent.mjs');
  writeFileSync(
    script,
    `
    import { writeFileSync } from 'node:fs';
    import { Readable, Writable } from 'node:stream';
    import { agent, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(import.meta.resolve('@agentclientprotocol/sdk'))};
    const conn = agent()
      .onRequest('initialize', () => ({ protocolVersion: PROTOCOL_VERSION,agentCapabilities:{promptCapabilities:{ image:${images} }} }))
      .onRequest('session/new', ({ params }) => {
        const env = Object.fromEntries(params.mcpServers[0].env.map(({ name, value }) => [name, value]));
        writeFileSync(${JSON.stringify(endpoint)}, JSON.stringify(env));
        return { sessionId: 'director-test' };
      })
      .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
    await conn.closed;
  `,
  );
  const config = new AppConfigStore(join(root, 'config'));
  config.write({
    ...config.read(),
    speechProfiles: [
      speechProfile,
      SpeechProfileSchema.parse({
        id: 'private-key-123-profile',
        name: '隐藏配置',
        driver: 'system_say',
        accessToken: 'private-other-token',
      }),
    ],
    activeSpeechProfileId: speechProfile.id,
    agentPermissionMode: mode,
    preferredAgent: { id: 'director-test', command: process.execPath, args: [script] },
  });
  const rasterizer = baseRasterizer();
  const synthesizer = vi.fn(async (text: string) => wave((text.codePointAt(0) ?? 0) % 32_768));
  const host = new WorkbenchHostController({
    ...options,
    config,
    autoConnectAgent: true,
    frames: rasterizer.inspector,
    ttsSynthesizer: synthesizer,
  });
  fixtures.push(async () => {
    try {
      await host.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  await host.dispatch({ type: 'create_work', directory, title: '导演工具工作区' });
  // 全量门禁并发时 ACP 适配器子进程冷启动偶发超过 8 秒，放宽到 15 秒（仍低于单测 20 秒上限）。
  async function connect() {
    await vi.waitFor(() => expect(host.getSnapshot().session.connection.status).toBe('ready'), {
      timeout: 15_000,
    });
    const { LINETEST_SOCKET: address, LINETEST_TOKEN: token } = JSON.parse(
      readFileSync(endpoint, 'utf8'),
    ) as {
      LINETEST_SOCKET: string;
      LINETEST_TOKEN: string;
    };
    const socket = createConnection(address);
    const lines = createInterface({ input: socket });
    fixtures.push(async () => {
      lines.close();
      socket.destroy();
    });
    const responses = lines[Symbol.asyncIterator]();
    const next = async () => {
      const item = await responses.next();
      if (item.done) throw Error('工具套接字提前关闭');
      return JSON.parse(String(item.value)) as {
        ready?: true;
        id?: string;
        output?: unknown;
        error?: string;
      };
    };
    await once(socket, 'connect');
    socket.write(JSON.stringify({ token }) + '\n');
    expect((await next()).ready).toBe(true);
    return { socket, next, lines };
  }
  let bridge = await connect();
  let callId = 0;
  async function call<Name extends VideoToolName>(name: Name, input: unknown) {
    const id = String(++callId);
    bridge.socket.write(JSON.stringify({ id, name, input }) + '\n');
    const response = await bridge.next();
    expect(response.id).toBe(id);
    if (response.error) throw Error(response.error);
    return VideoToolSchemas[name].output.parse(response.output) as ReturnType<
      (typeof VideoToolSchemas)[Name]['output']['parse']
    >;
  }
  const manifest = () => readFileSync(join(directory, 'linetest.json'), 'utf8');
  const work = () => WorkDocumentSchema.parse(JSON.parse(manifest()));
  const review = (cardId: string, action: 'accept' | 'preview' | 'reject') =>
    host.dispatch({
      type: 'review_card',
      cardId,
      action,
      reviewVersion: reviewVersion(host, cardId),
    });
  const command = async (commands: WorkCommand | WorkCommand[]) => {
    for (const command of Array.isArray(commands) ? commands : [commands])
      applyFixture(host, command);
  };
  return {
    root,
    directory,
    host,
    synthesizer,
    ...rasterizer,
    call,
    review,
    manifest,
    command,
    work,
    disconnect() {
      bridge.lines.close();
      bridge.socket.destroy();
    },
    async newConversation() {
      await host.dispatch({ type: 'create_conversation' });
      bridge = await connect();
      const id = host.getSnapshot().session.activeConversationId;
      if (!id) throw Error('缺少新会话');
      return id;
    },
  };
}

function clip(id: string, payload: unknown, startTick: number, endTick: number, fields = {}) {
  return ClipSchema.parse({
    id,
    title: id,
    range: { startTick, endTick },
    activeTakeId: 'old',
    takes: [{ id: 'old', label: '原稿', payload }],
    ...fields,
  });
}

const add = (trackId: string, clip: Clip): WorkCommand => ({ type: 'add_clip', trackId, clip });
const narration = (id: string, text: string, start: number, end: number, assetId?: string) =>
  add('voice', clip(id, { kind: 'narration', text, words: [], assetId }, start, end));

async function importScreenshot(f: Awaited<ReturnType<typeof openWork>>) {
  const filePath = join(f.root, '截图.png');
  writeFileSync(filePath, png);
  await f.host.dispatch({ type: 'import_asset', filePath });
  const asset = f.work().assets[0];
  assert(asset?.location.kind === 'external');
  return asset;
}

it('工具桥隐藏错误中的磁盘路径和出处中的跨平台绝对路径，保留相对路径', async () => {
  const f = await openWork();
  const example = clip('paths', { kind: 'primitive_scene', objects: [], actions: [] }, 0, 60000);
  for (const [index, file] of [
    'src/example.ts',
    'C:\\Users\\private-user\\demo.ts',
    '/home/private-user/My Files/a.ts',
  ].entries()) {
    example.provenance.push({
      id: 'p' + index,
      licenseStatus: 'unconfirmed',
      licenseNote: '授权文件：/Users/private-user/My Files/授权.pdf',
      source: { kind: 'code', file, startLine: 1, endLine: 2 },
    });
  }
  await f.command(add('main', example));
  for (const query of [{}, { clipId: 'paths', includeProvenance: true }]) {
    const response = JSON.stringify(await f.call('inspect_clip', query));
    expect(response).not.toContain('private-user');
    for (const path of ['src/example.ts', 'demo.ts', 'a.ts']) expect(response).toContain(path);
  }
  for (const path of [
    '/Users/private-user/My Files/image.png',
    'C:\\Users\\private-user\\image.png',
    '\\\\server\\share\\private-user\\a.png',
  ]) {
    vi.spyOn(f.inspector, 'inspect').mockRejectedValueOnce(
      new Error("ENOENT: open '" + path + "'"),
    );
    await expect(
      f.call('preview', { mode: 'frames', frameIndices: [0], aspectRatio: '16:9' }),
    ).rejects.toThrow(/^工具调用失败，请检查本地文件和服务配置$/);
  }
});

it('纯文本 ACP 只收到图片的尺寸、文件名、状态和建议，不携带图片字节', async () => {
  const f = await openWork('approval_required', {}, false);
  const asset = await importScreenshot(f);
  const data = Buffer.from('synthetic-jpeg').toString('base64');
  vi.spyOn(f.inspector, 'inspectImage').mockResolvedValue({ width: 123, height: 456, data });
  const result = await f.call('inspect_asset', { assetId: asset.id });
  const compact = buildCompactMcpToolResult(result);
  expect(compact.structuredContent).toMatchObject({
    path: '截图.png',
    imageSize: { width: 123, height: 456 },
    analysis: { status: 'skipped' },
    message: expect.stringMatching(/看不了图片.*设置 → AI 导演.*用文字描述界面/),
  });
  expect(compact.content.map((item) => item.type)).toEqual(['text']);
  expect(JSON.stringify(compact)).not.toContain(data);
});

it('查看未入轨的图片忽略视频时间，只在 MCP 图片块返回 JPEG，原件改变后拒绝读取', async () => {
  const f = await openWork();
  const asset = await importScreenshot(f);
  const data = Buffer.from('synthetic-jpeg').toString('base64');
  const encode = vi
    .spyOn(f.inspector, 'inspectImage')
    .mockResolvedValue({ width: 1, height: 1, data });
  for (const input of [{}, { frameAtSec: [123], retryAnalysis: true }]) {
    const result = await f.call('inspect_asset', { assetId: asset.id, ...input });
    expect(result.analysis.status).toBe('skipped');
    expect(result).toMatchObject({ path: '截图.png', external: true });
    expect(result.sourceFrames).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain(asset.location.path);
    const compact = buildCompactMcpToolResult(result);
    expect(compact.structuredContent).toMatchObject({
      image: true,
      imageSize: { width: 1, height: 1 },
    });
    expect(JSON.stringify(compact.structuredContent)).not.toContain(data);
    expect(compact.content).toEqual([
      { type: 'image', mimeType: 'image/jpeg', data },
      { type: 'text', text: JSON.stringify(compact.structuredContent) },
    ]);
  }
  expect(encode).toHaveBeenCalledWith(png, expect.any(AbortSignal));
  writeFileSync(asset.location.path, '已替换');
  await expect(f.call('inspect_asset', { assetId: asset.id })).rejects.toThrow(
    /^无法读取图片，请检查原件是否损坏或已更换$/,
  );
  expect(encode).toHaveBeenCalledTimes(2);
});

it('断线时中止进行中的图片缩放任务', async () => {
  const f = await openWork();
  const asset = await importScreenshot(f);
  const encode = vi
    .spyOn(f.inspector, 'inspectImage')
    .mockImplementation(
      (_bytes, signal) =>
        new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        ),
    );
  const response = f.call('inspect_asset', { assetId: asset.id }).catch(() => undefined);
  await vi.waitFor(() => expect(encode).toHaveBeenCalledOnce());
  f.disconnect();
  await vi.waitFor(() => expect(encode.mock.calls[0]?.[1].aborted).toBe(true));
  await response;
});

it.each(['待审', '接受后'])('%s的外部登记图片在抽帧和分镜中均显示原图', async (state) => {
  const f = await openWork();
  const asset = await importScreenshot(f);
  const { card } = await f.call('propose_timeline_edit', {
    summary: '查看参考图',
    commands: [add('main', clip('reference', { kind: 'media', assetId: asset.id }, 0, 60_000))],
  });
  if (state === '接受后') await f.review(card.cardId, 'accept');
  const target = state === '待审' ? { cardId: card.cardId } : {};
  for (const args of [
    { mode: 'frames', frameIndices: [28] },
    { mode: 'storyboard', sampleCount: 2 },
  ]) {
    f.capture.mockClear();
    const result = await f.call('preview', { ...args, ...target, aspectRatio: '16:9' });
    assert('frames' in result);
    for (const [index, frame] of result.frames.entries()) {
      expect
        .soft(frame.issues)
        .not.toContainEqual(expect.objectContaining({ kind: 'media_decode_failed' }));
      const html = f.capture.mock.calls[index]?.[0];
      expect.soft(html?.includes('data:image/png;base64,' + png.toString('base64'))).toBe(true);
    }
  }
});

it('大纲只按时间返回前 50 条未处理批注，接受修改卡后保留圈选并移出待办', async () => {
  const f = await openWork();
  const region = { x: 0.1, y: 0.2, width: 0.3, height: 0.4 };
  await f.command(narration('voice', '文案', 0, 60_000));
  const notes = Array.from({ length: 51 }, (_, i) => ({
    id: 'note-' + i,
    atTick: i + 1,
    text: '核对 ' + i,
    ...(i === 0 && { clipId: 'voice', durationTicks: 30_000 }),
  }));
  await f.command([
    {
      type: 'add_annotation',
      annotation: { id: 'past', atTick: 0, text: '已检查', status: 'resolved' },
    },
    ...notes.toReversed().map((note): WorkCommand => ({
      type: 'add_annotation',
      annotation: { ...note, status: 'open', region },
    })),
  ]);
  const outline = await f.call('get_work_outline', {});
  expect(outline.annotations).toEqual(notes.slice(0, 50));
  expect(outline.annotationsTruncated).toBe(true);
  const first = outline.annotations?.[0];
  assert(first);
  const before = f.manifest();
  const resolved = {
    id: first.id,
    atTick: first.atTick,
    clipId: first.clipId,
    text: first.text,
    status: 'resolved',
  };
  const { card } = await f.call('propose_timeline_edit', {
    summary: '标记已处理',
    commands: [{ type: 'update_annotation', annotation: resolved }],
  });
  expect(card.status).toBe('pending');
  expect(f.manifest()).toBe(before);
  await f.review(card.cardId, 'accept');
  expect(f.work().annotations).toContainEqual({ ...resolved, region, durationTicks: 30_000 });
  const after = await f.call('get_work_outline', { includeAssets: true });
  expect(after.annotations).toEqual(notes.slice(1));
  expect(after.annotationsTruncated).toBeUndefined();
});

const localRecognition = { driver: 'mcp', command: 'fixture', language: 'zh' } as const;
const alignedWords = [
  { text: '你好', startTick: 0, endTick: 24_000 },
  { text: '世界', startTick: 90_000, endTick: 120_000 },
];
const recognitionReply = {
  protocol: 'linetest-asr/1' as const,
  segments: [{ text: '你好世界', startTick: 0, endTick: 120_000, words: alignedWords }],
};

async function recordedVoice(f: Awaited<ReturnType<typeof openWork>>) {
  const wav = tone(16_000);
  const { samples, sampleRate, blockAlign } = narrationPcm(wav);
  samples.fill(0, 0.5 * sampleRate * blockAlign, 1.5 * sampleRate * blockAlign);
  await f.host.dispatch({
    type: 'save_recorded_voice',
    startTick: 6_000,
    wavBase64: wav.toString('base64'),
  });
  const voice = f.work().tracks.find((track) => track.kind === 'voice')?.clips[0];
  assert(voice);
  return voice;
}

it('导演对齐口播只提交一张待审卡，列出长停顿，接受后替换占位稿并写入词时间', async () => {
  const f = await openWork('auto_accept_edits');
  const voice = await recordedVoice(f);
  await f.host.dispatch({ type: 'save_speech_recognition', config: localRecognition });
  const asr = vi
    .spyOn(SpeechRecognitionService.prototype, 'transcribe')
    .mockResolvedValue(recognitionReply);
  try {
    const before = f.manifest();
    const { card } = await f.call('propose_narration', {
      mode: 'align',
      clipId: voice.id,
      detectSilences: true,
    });
    expect(card.status).toBe('pending');
    expect(card.commands.map((c) => c.type)).toEqual(['add_take', 'switch_take']);
    expect(card.summary).toContain('长停顿：0.50–1.50 秒');
    expect(asr).toHaveBeenCalledTimes(1);
    expect(f.manifest()).toBe(before);
    expect((await f.call('get_work_outline', {})).pendingCardCount).toBe(1);
    await f.review(card.cardId, 'accept');
    const work = f.work();
    const after = work.tracks.find((track) => track.kind === 'voice')?.clips[0];
    assert(after);
    expect(after.range).toEqual(voice.range);
    expect(work.assets).toHaveLength(1);
    expect(after.takes.find((take) => take.id === after.activeTakeId)?.payload).toMatchObject({
      kind: 'narration',
      text: '你好世界',
      assetId: work.assets[0]?.id,
      words: alignedWords,
    });
  } finally {
    asr.mockRestore();
  }
});

it('导演对齐保留已有文案、双语副行与同词锚点，仅填充空文案', async () => {
  const f = await openWork();
  await recordedVoice(f);
  const assetId = f.work().assets[0]?.id;
  assert(assetId);
  await f.host.dispatch({ type: 'save_speech_recognition', config: localRecognition });
  const asr = vi
    .spyOn(SpeechRecognitionService.prototype, 'transcribe')
    .mockResolvedValue(recognitionReply);
  try {
    for (const [i, text] of ['**你好**，世界！', ''].entries()) {
      const clipId = 'voice-' + i;
      const payload = {
        kind: 'narration',
        assetId,
        text,
        secondaryText: 'Hello world!',
        words: [{ id: 'keep', text: '你好', startTick: 10, endTick: 100 }],
      };
      await f.command(
        add('voice', clip(clipId, payload, 180_000 + i * 120_000, 300_000 + i * 120_000)),
      );
      const { card } = await f.call('propose_narration', { mode: 'align', clipId });
      expect(card.summary).not.toContain('长停顿');
      expect(card.commands[0]).toMatchObject({
        type: 'add_take',
        take: {
          payload: {
            ...payload,
            text: text || '你好世界',
            words: [{ ...alignedWords[0], id: 'keep' }, alignedWords[1]],
          },
        },
      });
    }
  } finally {
    asr.mockRestore();
  }
});

it('导演对齐拒绝无音频、非旁白、定稿、未配置与云端请求，识别失败不出卡', async () => {
  const f = await openWork();
  const voice = await recordedVoice(f);
  const assetId = f.work().assets[0]?.id;
  assert(assetId);
  await f.command([
    add('audio', clip('media', { kind: 'media', assetId, stream: 'audio' }, 0, 120_000)),
    narration('silent', '字幕', 180_000, 240_000),
    add('main', clip('scene', primitive, 0, 60_000)),
  ]);
  const asr = vi
    .spyOn(SpeechRecognitionService.prototype, 'transcribe')
    .mockRejectedValue(new Error('模拟识别失败'));
  const align = (clipId = voice.id) => f.call('propose_narration', { mode: 'align', clipId });
  try {
    await expect(align('silent')).rejects.toThrow('片段未关联录音素材');
    await expect(align('scene')).rejects.toThrow('旁白片段');
    await expect(align('media')).rejects.toThrow('旁白片段');
    await expect(align()).rejects.toThrow('请先配置语音识别服务');
    await f.host.dispatch({
      type: 'configure_plugin',
      pluginId: 'openai_speech',
      enabled: true,
      settings: { baseUrl: 'https://asr.example.test', apiKey: 'synthetic-only' },
    });
    await expect(align()).rejects.toThrow('这段口播需要发到云端识别，需先请用户确认');
    await f.host.dispatch({ type: 'save_speech_recognition', config: localRecognition });
    await f.command({ type: 'lock_clip', clipId: voice.id });
    await expect(align()).rejects.toThrow('片段受定稿锁保护，无法对齐或粗剪');
    expect(asr).not.toHaveBeenCalled();
    await f.command({ type: 'unlock_clip', clipId: voice.id });
    await expect(align()).rejects.toThrow('模拟识别失败');
    asr.mockResolvedValueOnce({ protocol: 'linetest-asr/1', segments: [] });
    await expect(align()).rejects.toThrow('未识别到片段范围内的词');
    asr.mockImplementationOnce(async () => {
      await f.command({ type: 'set_aspect_ratio', aspectRatio: '9:16' });
      return recognitionReply;
    });
    await expect(align()).rejects.toThrow('识别期间作品已修改');
    expect((await f.call('get_work_outline', {})).pendingCardCount).toBe(0);
  } finally {
    asr.mockRestore();
  }
});

it('按路径、采用候选或出处查看片段，冲突的参数返回可执行的中文提示', async () => {
  const f = await openWork();
  const path = 'scenes/current.ts';
  const source = 'export function evalFrame(){return "<svg/>"}';
  writeFileSync(join(f.directory, path), source);
  const entry = {
    id: 'binding',
    licenseStatus: 'unconfirmed',
    source: { kind: 'code', file: 'src/demo.ts', startLine: 1, endLine: 1 },
  };
  await f.command(
    add(
      'main',
      clip('example', { kind: 'custom_scene', path, props: {} }, 0, 60_000, {
        provenance: [entry],
      }),
    ),
  );
  expect(await f.call('inspect_clip', { clipId: 'example', includeSource: true })).toMatchObject({
    source: { path, source },
  });
  for (const lookup of [{}, { source: 'demo.ts' }])
    expect(await f.call('inspect_clip', lookup)).toMatchObject({
      matches: [{ clipId: 'example', provenance: entry }],
    });
  expect(
    await f.call('inspect_clip', { clipId: 'example', includeProvenance: true, source: 'demo.ts' }),
  ).toMatchObject({ provenance: [{ clipId: 'example', provenance: entry }] });
  expect(
    await f.call('inspect_clip', { clipId: 'example', includeProvenance: true, source: 'else.ts' }),
  ).toMatchObject({ provenance: [] });
  for (const conflict of [
    { path, clipId: 'example' },
    { path, source: 'demo.ts' },
    { clipId: 'example', includeSource: true, includeProvenance: true },
    { clipId: 'example', source: 'demo.ts' },
  ])
    await expect(f.call('inspect_clip', conflict)).rejects.toThrow(/请.*(path|includeProvenance)/);
});

it('批量配音拒绝单句专用参数，单句路径支持文案与候选名称', async () => {
  const f = await openWork();
  await f.command(narration('voice', '初稿', 0, 60_000));
  for (const args of [
    { text: '重读' },
    { clipIds: ['voice'], syncVisualTrack: false, takeLabel: '重读' },
    { clipIds: ['a', 'b'], text: '重读' },
  ]) {
    await expect(f.call('propose_narration', { mode: 'synthesize', ...args })).rejects.toThrow(
      '仅适用于单句配音',
    );
  }
  const single = SingleNarration.output.parse(
    await f.call('propose_narration', {
      mode: 'synthesize',
      clipIds: ['voice'],
      text: '重读',
      takeLabel: '新录音',
    }),
  );
  expect(single.card.commands).toContainEqual(
    expect.objectContaining({
      type: 'add_take',
      take: expect.objectContaining({
        label: '新录音',
        payload: expect.objectContaining({ text: '重读' }),
      }),
    }),
  );
});

it('大纲给出作品、时长和待审状态，语音档只输出公开摘要', async () => {
  const f = await openWork();
  await f.command(narration('hello', '你好。', 0, 60_000));
  await f.call('propose_auto_edit', { kind: 'silent_pacing' });
  const outline = await f.call('get_work_outline', {});
  expect(outline).toMatchObject({
    title: '导演工具工作区',
    totalDurationTicks: 60_000,
    pendingCardCount: 1,
  });
  expect(outline.tracks.find(({ id }) => id === 'voice')?.clips).toMatchObject([
    { id: 'hello', locked: false },
  ]);
  const { inventory: listed } = await f.call('get_work_outline', { includeAssets: true });
  assert(listed);
  expect(listed).toMatchObject({
    assets: [],
    activeSpeechProfileId: speechProfile.id,
    speechProfiles: [
      {
        id: speechProfile.id,
        name: '配音 [已隐藏]',
        configured: true,
        hasSecret: true,
      },
    ],
  });
  expect(listed.speechProfiles).toHaveLength(1);
  expect(listed.speechProfiles[0]).not.toHaveProperty('baseUrl');
  for (const secret of [
    ...tokenSecrets,
    'private-other-token',
    'apiKey',
    'accessToken',
    'headers',
    'X-Private',
  ])
    expect(JSON.stringify(listed)).not.toContain(secret);
});

it('源码只读取正式或暂存文件，拒绝不存在、越界、软链接和硬链接', async () => {
  const f = await openWork();
  const source = 'export function renderFrame() { return "<svg/>" }';
  const outside = join(f.root, 'outside.ts');
  writeFileSync(outside, 'private');
  symlinkSync(outside, join(f.directory, 'scenes/link.ts'));
  const before = f.manifest();
  for (const path of ['scenes/published.ts', 'scenes/.staging/candidate.ts']) {
    writeFileSync(join(f.directory, path), source);
    expect(await f.call('inspect_clip', { path })).toEqual({ path, source });
  }
  await expect(f.call('inspect_clip', { path: 'scenes/missing.ts' })).rejects.toThrow('文件不存在');
  await expect(f.call('inspect_clip', { path: 'scenes/link.ts' })).rejects.toThrow('链接或越界');
  await expect(f.call('inspect_clip', { path: 'scenes/../outside.ts' })).rejects.toThrow();
  linkSync(outside, join(f.directory, 'scenes/hard.ts'));
  await expect(f.call('inspect_clip', { path: 'scenes/hard.ts' })).rejects.toThrow('独立源码文件');
  expect(f.manifest()).toBe(before);
});

it('源码读取拒绝目录别名、过大文件和校验后被换入的普通文件', async () => {
  const f = await openWork();
  const external = join(f.root, 'external');
  mkdirSync(external);
  writeFileSync(join(external, 'same.ts'), '外部内容');
  symlinkSync(external, join(f.directory, 'scenes/alias'));
  await expect(f.call('inspect_clip', { path: 'scenes/alias/same.ts' })).rejects.toThrow(
    '链接或越界',
  );
  writeFileSync(join(f.directory, 'scenes/large.ts'), Buffer.alloc(2 * 1024 * 1024 + 1));
  await expect(f.call('inspect_clip', { path: 'scenes/large.ts' })).rejects.toThrow('超过 2 MiB');

  const relative = 'scenes/swapped.ts';
  const path = join(f.directory, relative);
  writeFileSync(path, '已校验源码');
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
  let replaced = false;
  vi.mocked(openSync).mockImplementation((name, ...args) => {
    if (typeof name === 'string' && name.endsWith('/swapped.ts') && !replaced) {
      replaced = true;
      renameSync(path, join(f.directory, 'scenes/original.ts'));
      writeFileSync(path, '换入的源码');
    }
    return fs.openSync(name, ...args);
  });
  try {
    await expect(f.call('inspect_clip', { path: relative })).rejects.toThrow(
      '自定义画面路径已变化',
    );
    expect(replaced).toBe(true);
  } finally {
    vi.mocked(openSync).mockImplementation(fs.openSync);
  }
});

it('暂存模板通过编译和冒烟渲染，且可独立抽取投影帧和报告布局问题', async () => {
  const f = await openWork();
  await f.command(
    add(
      'overlay',
      clip('note', primitive, 0, 60_000, {
        transform: {
          x: -0.9,
          y: 0,
          width: 1,
          height: 1,
          rotationDegrees: 0,
          opacity: 1,
          blendMode: 'normal',
          fit: 'contain',
        },
      }),
    ),
  );
  const before = f.manifest();
  const other = await f.call('propose_timeline_edit', {
    summary: '其他正在试看的卡',
    commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
  });
  await f.review(other.card.cardId, 'preview');
  const template = SceneBranches.template.output.parse(
    await f.call('propose_scene', {
      kind: 'template',
      templateId: 'canvas_blueprint_orbit',
      summary: '加入舞台',
      startTick: 0,
    }),
  );
  expect(template.card.status).toBe('pending');
  expect(f.surface).toHaveBeenCalledTimes(2);
  const source = SceneSource.output.parse(
    await f.call('inspect_clip', { path: template.stagingPath }),
  );
  expect(source.source).toContain('renderFrame');
  const input = { aspectRatio: '16:9', frameIndices: [0] };
  const projection = PreviewBranches.frames.output.parse(
    await f.call('preview', { mode: 'frames', ...input, cardId: template.card.cardId }),
  );
  expect(f.surface).toHaveBeenCalledTimes(3);
  expect(f.surface.mock.lastCall?.[0]).toMatchObject({ path: template.stagingPath });
  expect(f.capture.mock.lastCall?.[0]).toContain('data-surface-runtime="canvas2d"');
  expect(projection.frames[0]?.image).toEqual({
    mimeType: 'image/png',
    data: png.toString('base64'),
  });
  expect(projection.frames[0]?.issues).toContainEqual(
    expect.objectContaining({ kind: 'outside_safe_area', elementIds: ['note'] }),
  );
  expect(f.host.getSnapshot().view).toMatchObject({ status: 'preview', cardId: other.card.cardId });
  await f.call('preview', { mode: 'frames', ...input });
  expect(f.capture.mock.lastCall?.[0]).not.toContain('data-surface-runtime');
  expect(f.manifest()).toBe(before);
  await expect(f.call('preview', { mode: 'frames', ...input, cardId: 'missing' })).rejects.toThrow(
    '修改卡不存在',
  );
  await f.review(template.card.cardId, 'accept');
  const promoted = template.stagingPath.replace('scenes/.staging/', 'scenes/');
  expect(existsSync(join(f.directory, template.stagingPath))).toBe(false);
  expect(readFileSync(join(f.directory, promoted), 'utf8')).toBe(source.source);
  expect(f.manifest()).toContain(promoted);
  await expect(
    f.call('preview', { mode: 'frames', ...input, cardId: template.card.cardId }),
  ).rejects.toThrow('待审修改卡');
});

it('批量配音保留旧稿，逐句排时并同步主画，只提交一张可撤销的卡', async () => {
  const f = await openWork();
  await f.command([
    add('main', clip('first', primitive, 0, 60_000)),
    add('main', clip('second', primitive, 60_000, 120_000)),
    add('main', clip('tail', primitive, 120_000, 180_000)),
    narration('a', '**SQL**。', 0, 60_000),
    narration('b', '第二句。', 60_000, 120_000),
    { type: 'set_pronunciation_dict', rules: [{ id: 'sql', term: 'SQL', reading: '读法' }] },
  ]);
  const before = f.manifest();
  const beforeUndo = f.host.getSnapshot().undoCount;
  const result = BatchNarration.output.parse(
    await f.call('propose_narration', {
      mode: 'synthesize',
      clipIds: ['b', 'a'],
      syncVisualTrack: true,
    }),
  );
  expect(result).toMatchObject({
    card: { status: 'pending' },
    synthesizedClipIds: ['a', 'b'],
    durationByClip: { a: 120_000, b: 120_000 },
    visualSynced: true,
  });
  expect(f.synthesizer.mock.calls.map(([text]) => text)).toEqual(['读法。', '第二句。']);
  expect(f.manifest()).toBe(before);
  expect(f.host.getSnapshot().undoCount).toBe(beforeUndo);
  await f.review(result.card.cardId, 'preview');
  const now = f.host.getSnapshot().view;
  expect(now.status).toBe('preview');
  if (now.status !== 'preview') throw Error('缺少待审卡投影');
  const pendingAsset = now.work.assets[0];
  if (!pendingAsset) throw Error('待审配音未关联音频');
  const { bytes } = await f.host.readAsset(pendingAsset.id);
  expect(Buffer.from(bytes).includes('ignored-tail')).toBe(false);
  await f.review(result.card.cardId, 'accept');
  expect(
    f
      .work()
      .tracks.find(({ id }) => id === 'main')
      ?.clips.map(({ range }) => range),
  ).toEqual([
    { startTick: 0, endTick: 120_000 },
    { startTick: 120_000, endTick: 240_000 },
    { startTick: 240_000, endTick: 300_000 },
  ]);
  const voices = f.work().tracks.find(({ id }) => id === 'voice')?.clips ?? [];
  expect(voices.map(({ range }) => range)).toEqual([
    { startTick: 0, endTick: 120_000 },
    { startTick: 120_000, endTick: 240_000 },
  ]);
  expect(voices[0]?.takes).toMatchObject([
    { id: 'old', payload: { text: '**SQL**。', words: [] } },
    {
      payload: {
        text: '**SQL**。',
        words: [
          { text: 'SQL', startTick: 0 },
          { text: '。', endTick: 120_000 },
        ],
        assetId: pendingAsset.id,
      },
    },
  ]);
  expect(f.host.getSnapshot().undoCount).toBe(beforeUndo + 1);
  await f.host.dispatch({ type: 'undo' });
  expect(f.manifest()).toBe(before);
});

it('批量配音真实 WAV 短于占位时，ripple 收拢空白并同步收缩主画、叠加轨与转场，compress_gaps 保持总长', async () => {
  const f = await openWork();
  const sec = (s: number) => Math.round(s * 60_000);
  const transition = {
    id: 'fade-1-2',
    fromClipId: 'shot-1',
    toClipId: 'shot-2',
    kind: 'fade' as const,
    durationTicks: sec(0.4),
  };
  await f.command([
    add('main', clip('shot-1', primitive, sec(0), sec(6))),
    add('main', clip('shot-2', primitive, sec(5.6), sec(11.6))),
    add('main', clip('shot-3', primitive, sec(11.6), sec(17.6))),
    add('main', clip('outro', primitive, sec(17.6), sec(20.6))),
    { type: 'add_transition', transition },
    narration('v1', '第一句短配音。', sec(0), sec(5.6)),
    narration('v2', '第二句短配音。', sec(6), sec(11.1)),
    narration('v3', '第三句短配音。', sec(11.6), sec(17.6)),
    add('overlay', clip('ov-shot2', primitive, sec(7), sec(9))),
    add('overlay', clip('ov-watermark', primitive, sec(0), sec(20.6))),
    { type: 'add_track', track: { id: 'bgm', kind: 'audio', title: '底乐' } },
    add('bgm', clip('bgm-bed', primitive, sec(0), sec(20.6))),
  ]);
  const durationsByText: Record<string, number> = {
    '第一句短配音。': 3.6,
    '第二句短配音。': 3.1,
    '第三句短配音。': 4.0,
  };
  f.synthesizer.mockImplementation(async (text: string) =>
    wave((text.codePointAt(0) ?? 0) % 32_768, durationsByText[text] ?? 2),
  );

  // 先验证 compress_gaps：旁白各自缩短但后段不前移，主画不收缩以保持总长，拒绝后恢复原状
  const before = f.manifest();
  const compress = BatchNarration.output.parse(
    await f.call('propose_narration', {
      mode: 'synthesize',
      clipIds: ['v1', 'v2', 'v3'],
      retimeStrategy: 'compress_gaps',
      syncVisualTrack: true,
    }),
  );
  expect(compress).toMatchObject({
    card: { status: 'pending' },
    synthesizedClipIds: ['v1', 'v2', 'v3'],
    durationByClip: { v1: sec(3.6), v2: sec(3.1), v3: sec(4) },
    visualSynced: false,
  });
  await f.review(compress.card.cardId, 'preview');
  const compressView = f.host.getSnapshot().view;
  expect(compressView.status).toBe('preview');
  if (compressView.status !== 'preview') throw Error('缺少 compress_gaps 投影');
  expect(
    compressView.work.tracks
      .find(({ id }) => id === 'voice')
      ?.clips.map(({ id, range }) => [id, range.startTick, range.endTick]),
  ).toEqual([
    ['v1', sec(0), sec(3.6)],
    ['v2', sec(6), sec(9.1)],
    ['v3', sec(11.6), sec(15.6)],
  ]);
  await f.review(compress.card.cardId, 'reject');
  expect(f.manifest()).toBe(before);

  // 再验证默认 ripple + syncVisualTrack: true：单卡收拢空白并同步收缩主画与所属叠加轨
  const beforeUndo = f.host.getSnapshot().undoCount;
  const result = BatchNarration.output.parse(
    await f.call('propose_narration', {
      mode: 'synthesize',
      clipIds: ['v1', 'v2', 'v3'],
      retimeStrategy: 'ripple',
      syncVisualTrack: true,
    }),
  );
  expect(result).toMatchObject({
    card: { status: 'pending' },
    synthesizedClipIds: ['v1', 'v2', 'v3'],
    durationByClip: { v1: sec(3.6), v2: sec(3.1), v3: sec(4) },
    visualSynced: true,
  });
  expect(f.manifest()).toBe(before);

  await f.review(result.card.cardId, 'accept');
  const accepted = f.work();
  const rangesOf = (trackId: string) =>
    accepted.tracks
      .find(({ id }) => id === trackId)
      ?.clips.map(({ id, range }) => [id, range.startTick, range.endTick]);
  expect(rangesOf('voice')).toEqual([
    ['v1', sec(0), sec(3.6)],
    ['v2', sec(4), sec(7.1)],
    ['v3', sec(7.6), sec(11.6)],
  ]);
  expect(rangesOf('main')).toEqual([
    ['shot-1', sec(0), sec(4)],
    ['shot-2', sec(3.6), sec(7.6)],
    ['shot-3', sec(7.6), sec(11.6)],
    ['outro', sec(11.6), sec(14.6)],
  ]);
  expect(rangesOf('overlay')).toEqual([
    ['ov-shot2', sec(5), sec(7)],
    ['ov-watermark', sec(0), sec(14.6)],
  ]);
  expect(rangesOf('bgm')).toEqual([['bgm-bed', sec(0), sec(14.6)]]);
  expect(accepted.transitions).toEqual([transition]);
  expect(f.host.getSnapshot().undoCount).toBe(beforeUndo + 1);
  await f.host.dispatch({ type: 'undo' });
  expect(f.manifest()).toBe(before);
});

it('主进程集成：真实多幕短 WAV 批量配音时钳位防错位、整幕叠加/音效/底乐同步并上报 clampedMainClips 与 beatsNeedRealign', async () => {
  const f = await openWork();
  const sec = (s: number) => Math.round(s * 60_000);
  const primitiveWithAction = (
    id: string,
    startSec: number,
    endSec: number,
    actionEndSec: number,
  ) =>
    clip(
      id,
      {
        kind: 'primitive_scene',
        objects: [{ id: `${id}-box`, kind: 'callout_card', title: id, body: '说明' }],
        actions: [
          {
            id: `${id}-act`,
            targetId: `${id}-box`,
            kind: 'highlight',
            timing: { atTick: sec(actionEndSec - 0.5) },
            durationTicks: sec(0.5),
            params: {},
          },
        ],
      },
      sec(startSec),
      sec(endSec),
    );
  const templateOverlay = (
    id: string,
    startSec: number,
    endSec: number,
    props: Extract<Take['payload'], { kind: 'custom_scene' }>['props'],
  ) =>
    clip(
      id,
      {
        kind: 'custom_scene',
        path: `scenes/${id}.ts`,
        runtime: 'canvas2d',
        props,
      },
      sec(startSec),
      sec(endSec),
    );

  const bgmAsset = {
    id: 'bgm-asset',
    kind: 'audio' as const,
    sha256: 'b'.repeat(64),
    durationTicks: sec(16),
    licenseStatus: 'owned' as const,
    location: { kind: 'archived' as const, path: 'assets/bgm.wav' },
  };
  const sfxAsset = {
    id: 'sfx-asset',
    kind: 'audio' as const,
    sha256: 'c'.repeat(64),
    durationTicks: sec(1),
    licenseStatus: 'owned' as const,
    location: { kind: 'archived' as const, path: 'assets/sfx.wav' },
  };

  await f.command([
    { type: 'register_asset', asset: bgmAsset },
    { type: 'register_asset', asset: sfxAsset },
    // 第一幕（3 主画含动作：分别钳位于 3.5s / 6.7s / 7.2s）+ 第二幕（2 主画）
    add('main', primitiveWithAction('m1-1', 0, 6.8, 3.5)),
    add('main', primitiveWithAction('m1-2', 6.8, 15.2, 6.7)),
    add('main', primitiveWithAction('m1-3', 15.2, 23.8, 7.2)),
    add('main', primitiveWithAction('m2-1', 23.8, 30.8, 4.0)),
    add('main', primitiveWithAction('m2-2', 30.8, 40.6, 5.0)),
    narration('n1-1', '短句一。', sec(0), sec(6.5)),
    narration('n1-2', '短句二。', sec(6.8), sec(14.9)),
    narration('n1-3', '短句三。', sec(15.2), sec(23.2)),
    narration('n2-1', '第二幕第一句。', sec(23.8), sec(30.5)),
    narration('n2-2', '第二幕第二句。', sec(30.8), sec(40.0)),
    add(
      'overlay',
      templateOverlay('ov-act1', 0, 23.8, {
        stages: [
          { at: 0, props: { title: '第一幕阶段一' } },
          { at: 7, props: { title: '第一幕阶段二', beats: [0.5, 2.0] } },
        ],
      }),
    ),
    add(
      'overlay',
      templateOverlay('ov-act2', 23.8, 40.6, {
        title: '第二幕',
        beats: [0.5, 3.0],
      }),
    ),
    add('overlay', clip('ov-watermark', primitive, sec(0), sec(40.6))),
    { type: 'add_track', track: { id: 'bgm', kind: 'audio', title: '底乐' } },
    add('bgm', {
      ...clip(
        'bgm-full',
        {
          kind: 'media',
          assetId: bgmAsset.id,
          stream: 'audio',
          playback: { mode: 'play', speed: 1, reverse: false, loop: true },
        },
        sec(0),
        sec(40.6),
      ),
      effects: [
        {
          id: 'bgm-gain',
          kind: 'gain',
          range: { startTick: 0, endTick: sec(40.6) },
          gainDb: -20,
          fadeInTicks: sec(0.5),
          fadeOutTicks: sec(1.0),
        },
      ],
    }),
    { type: 'add_track', track: { id: 'sfx', kind: 'audio', title: '音效' } },
    add(
      'sfx',
      clip(
        'sfx-act1-tail',
        { kind: 'media', assetId: sfxAsset.id, stream: 'audio' },
        sec(23.4),
        sec(23.6),
      ),
    ),
    add(
      'sfx',
      clip(
        'sfx-act2',
        { kind: 'media', assetId: sfxAsset.id, stream: 'audio' },
        sec(40.0),
        sec(40.3),
      ),
    ),
  ]);

  const durationsByText: Record<string, number> = {
    '短句一。': 3.0,
    '短句二。': 3.6,
    '短句三。': 3.0,
  };
  f.synthesizer.mockImplementation(async (text: string) =>
    wave((text.codePointAt(0) ?? 0) % 32_768, durationsByText[text] ?? 2),
  );

  const before = f.manifest();
  const result = BatchNarration.output.parse(
    await f.call('propose_narration', {
      mode: 'synthesize',
      clipIds: ['n1-1', 'n1-2', 'n1-3'],
      retimeStrategy: 'ripple',
      syncVisualTrack: true,
    }),
  );

  expect(result.card.status).toBe('pending');
  expect(result.visualSynced).toBe(true);
  expect(result.clampedMainClips).toEqual([
    expect.objectContaining({
      clipId: 'm1-1',
      requestedTicks: sec(3.5),
      appliedTicks: sec(3.3),
      unappliedSeconds: 0.2,
    }),
    expect.objectContaining({
      clipId: 'm1-2',
      requestedTicks: sec(4.5),
      appliedTicks: sec(1.7),
      unappliedSeconds: 2.8,
    }),
    expect.objectContaining({
      clipId: 'm1-3',
      requestedTicks: sec(5.0),
      appliedTicks: sec(1.4),
      unappliedSeconds: 3.6,
    }),
  ]);
  expect(result.beatsNeedRealign).toEqual(['ov-act1']);
  expect(result.message).toContain('m1-1');
  expect(result.message).toContain('ov-act1');
  // 卡片内包含主画收缩/移动、旁白回退、叠加轨、音效与底乐裁尾命令
  expect(result.card.commands.some((c) => c.type === 'trim_clip' && c.clipId === 'bgm-full')).toBe(
    true,
  );
  expect(result.card.commands.some((c) => c.type === 'trim_clip' && c.clipId === 'ov-act1')).toBe(
    true,
  );
  expect(
    result.card.commands.some((c) => c.type === 'move_clip' && c.clipId === 'sfx-act1-tail'),
  ).toBe(true);

  await f.review(result.card.cardId, 'accept');
  const accepted = f.work();
  const rangesOf = (trackId: string) =>
    accepted.tracks
      .find(({ id }) => id === trackId)
      ?.clips.map(({ id, range }) => [id, range.startTick, range.endTick]);

  // 第一幕共缩 6.4s（23.8s -> 17.4s），新片尾 34.2s（40.6 - 6.4）
  expect(rangesOf('main')).toEqual([
    ['m1-1', sec(0), sec(3.5)],
    ['m1-2', sec(3.5), sec(10.2)],
    ['m1-3', sec(10.2), sec(17.4)],
    ['m2-1', sec(17.4), sec(24.4)],
    ['m2-2', sec(24.4), sec(34.2)],
  ]);
  // 旁白起点与每个主画起点严格一一对齐，零漂移
  expect(rangesOf('voice')).toEqual([
    ['n1-1', sec(0), sec(3.0)],
    ['n1-2', sec(3.5), sec(7.1)],
    ['n1-3', sec(10.2), sec(13.2)],
    ['n2-1', sec(17.4), sec(24.1)],
    ['n2-2', sec(24.4), sec(33.6)],
  ]);
  expect(rangesOf('overlay')).toEqual([
    ['ov-act1', sec(0), sec(17.4)],
    ['ov-act2', sec(17.4), sec(34.2)],
    ['ov-watermark', sec(0), sec(34.2)],
  ]);
  expect(rangesOf('bgm')).toEqual([['bgm-full', sec(0), sec(34.2)]]);
  const bgmAfter = accepted.tracks.find(({ id }) => id === 'bgm')?.clips[0];
  expect(bgmAfter?.effects[0]).toMatchObject({
    kind: 'gain',
    range: { startTick: 0, endTick: sec(34.2) },
    fadeInTicks: sec(0.5),
    fadeOutTicks: sec(1.0),
  });
  expect(rangesOf('sfx')).toEqual([
    ['sfx-act1-tail', sec(17.2), sec(17.4)],
    ['sfx-act2', sec(33.6), sec(33.9)],
  ]);

  // 全片新片尾时长严格为 34.2s，单次撤销恢复原状
  const filmEnd = Math.max(...accepted.tracks.flatMap((t) => t.clips.map((c) => c.range.endTick)));
  expect(filmEnd).toBe(sec(34.2));
  await f.host.dispatch({ type: 'undo' });
  expect(f.manifest()).toBe(before);
});

it('主进程集成：原理模板完全遮挡主画放开动画钳位，返回点名标题、beatsNeedRealignDetails 与 occlusionRelaxedMainClipIds', async () => {
  const f = await openWork();
  const sec = (s: number) => Math.round(s * 60_000);
  const primitiveWithAction = (
    id: string,
    title: string,
    startSec: number,
    endSec: number,
    actionEndSec: number,
  ) => ({
    ...clip(
      id,
      {
        kind: 'primitive_scene',
        objects: [{ id: `${id}-box`, kind: 'callout_card', title, body: '说明' }],
        actions: [
          {
            id: `${id}-act`,
            targetId: `${id}-box`,
            kind: 'highlight',
            timing: { atTick: sec(actionEndSec - 0.5) },
            durationTicks: sec(0.5),
            params: {},
          },
        ],
      },
      sec(startSec),
      sec(endSec),
    ),
    title,
  });

  await f.command([
    // 第一幕被原理模板整幕覆盖；第二幕无叠加遮挡
    add('main', primitiveWithAction('m1-1', '第一幕 · 镜1 逐词生成', 0, 6.8, 3.5)),
    add('main', primitiveWithAction('m1-2', '第一幕 · 镜2 显存带宽', 6.8, 15.2, 6.7)),
    add('main', primitiveWithAction('m1-3', '第一幕 · 镜3 瓶颈根因', 15.2, 23.8, 7.2)),
    add('main', primitiveWithAction('m2-1', '第二幕 · 镜1 草稿模型', 23.8, 30.8, 5.0)),
    narration('n1-1', '短句一。', sec(0), sec(6.5)),
    narration('n1-2', '短句二。', sec(6.8), sec(14.9)),
    narration('n1-3', '短句三。', sec(15.2), sec(23.2)),
    narration('n2-1', '第二幕短句。', sec(23.8), sec(30.5)),
    add('overlay', {
      ...clip(
        'ov-act1',
        {
          kind: 'custom_scene',
          path: 'scenes/ov-act1.ts',
          runtime: 'canvas2d',
          templateId: 'principle_timeline_bars',
          props: {
            stages: [
              { at: 0, props: { title: '第一幕阶段一' } },
              { at: 7, props: { title: '第一幕阶段二', beats: [0.5, 2.0] } },
            ],
          },
        },
        sec(0),
        sec(23.8),
      ),
      title: '第一幕 · 逐词解码与显存带宽',
    }),
  ]);

  const durationsByText: Record<string, number> = {
    '短句一。': 3.0,
    '短句二。': 3.6,
    '短句三。': 3.0,
    '第二幕短句。': 3.2,
  };
  f.synthesizer.mockImplementation(async (text: string) =>
    wave((text.codePointAt(0) ?? 0) % 32_768, durationsByText[text] ?? 2),
  );

  const result = BatchNarration.output.parse(
    await f.call('propose_narration', {
      mode: 'synthesize',
      clipIds: ['n1-1', 'n1-2', 'n1-3', 'n2-1'],
      retimeStrategy: 'ripple',
      syncVisualTrack: true,
    }),
  );

  expect(result.visualSynced).toBe(true);
  // 第一幕 3 个被遮挡主画全部放开动画钳位，不进入 clampedMainClips
  expect(result.occlusionRelaxedMainClipIds).toEqual(['m1-1', 'm1-2', 'm1-3']);
  // 第二幕无遮挡主画仍按动画钳位并带标题
  expect(result.clampedMainClips).toEqual([
    expect.objectContaining({
      clipId: 'm2-1',
      title: '第二幕 · 镜1 草稿模型',
      unappliedSeconds: 1.5,
    }),
  ]);
  // 第一幕叠加从 [0, 23.8] 缩至 [0, 10.8]（3.3 + 3.9 + 3.6 = 10.8s）
  expect(result.beatsNeedRealign).toEqual(['ov-act1']);
  expect(result.beatsNeedRealignDetails).toEqual([
    {
      clipId: 'ov-act1',
      title: '第一幕 · 逐词解码与显存带宽',
      trackId: 'overlay',
      templateId: 'principle_timeline_bars',
      startSeconds: 0,
      endSeconds: 10.8,
    },
  ]);
  // message 三段均点名片段标题
  expect(result.message).toContain(
    '「第二幕 · 镜1 草稿模型」（未收拢 1.50s，保护原语动画最晚动作时刻（5s），clipId m2-1）',
  );
  expect(result.message).toContain('「第一幕 · 镜1 逐词生成」（clipId m1-1）');
  expect(result.message).toContain('「第一幕 · 镜2 显存带宽」（clipId m1-2）');
  expect(result.message).toContain('「第一幕 · 镜3 瓶颈根因」（clipId m1-3）');
  expect(result.message).toContain(
    '「第一幕 · 逐词解码与显存带宽」（principle_timeline_bars，叠加层 0.00–10.80s，clipId ov-act1）',
  );
});

it('界面复刻通过导演桥回传跨帧去重诊断，试看和抽帧只渲染净化后的内容', async () => {
  const f = await openWork();
  const code = `
    export function pointerPath(){return [{at:0.2,target:"save",click:true}]}
    export function renderFrame({ui,progress}) {
      return {
        html:'<script>unsafeBody()</script><button onclick="unsafeClick()" data-lt-id="save">保存</button>',
        css: ui.pressed('save') ? 'button{transform:rotateX(10deg)}' :
          progress === 1 ? 'button{will-change:transform}' : 'button{opacity:0}'
      };
    }`;
  const result = await f.call('propose_custom_scene', {
    summary: '界面交互',
    runtime: 'html',
    fileName: 'ui.ts',
    takeId: 'demo',
    label: '保存',
    durationTicks: 60_000,
    code,
  });
  const { card, stagingPath, diagnostics } = result;
  expect(diagnostics?.map((d) => d.code).sort()).toEqual([
    'hidden_opacity',
    'transform_3d',
    'unsafe_attribute',
    'unsafe_tag',
    'will_change',
  ]);
  expect(diagnostics?.every((d) => d.message.length > 0)).toBe(true);
  const receipt = buildCompactMcpToolResult(result);
  expect(receipt.structuredContent).toMatchObject({ diagnostics });
  expect(readFileSync(join(f.directory, stagingPath), 'utf8')).toBe(code);
  await f.review(card.cardId, 'preview');
  const view = f.host.getSnapshot().view;
  assert(view.status === 'preview');
  expect(view.work.assets).toHaveLength(1);
  await f.call('preview', {
    mode: 'frames',
    aspectRatio: '16:9',
    frameIndices: [6],
    cardId: card.cardId,
  });
  const html = f.capture.mock.lastCall?.[0];
  expect(html).toContain('<foreignObject');
  expect(html).toContain('data-lt-pointer');
  expect(html).toContain('保存');
  expect(html).toContain('will-change:auto!important');
  expect(f.surface).not.toHaveBeenCalled();
  const unsafe = /<script>|unsafeBody|onclick|unsafeClick/i;
  expect(JSON.stringify([result, receipt, view, html, f.manifest()])).not.toMatch(unsafe);
  await f.review(card.cardId, 'accept');
  await f.call('preview', { mode: 'frames', aspectRatio: '16:9', frameIndices: [6] });
  expect(f.capture.mock.lastCall?.[0]).toBe(html);
  expect(JSON.stringify(f.manifest())).not.toMatch(unsafe);

  const clipId = f.work().tracks.find((t) => t.kind === 'main')?.clips[0]?.id;
  assert(clipId);
  const clean = 'export function renderFrame({width}: {width:number}){return "<b>按钮</b>"}';
  const next = await f.call('propose_custom_scene', {
    clipId,
    summary: '修正界面',
    runtime: 'html',
    fileName: 'fixed.ts',
    takeId: 'fixed',
    label: '按钮',
    code: clean,
  });
  expect(next).not.toHaveProperty('diagnostics');
  await f.review(next.card.cardId, 'accept');
  expect(await f.call('inspect_clip', { clipId, includeSource: true })).toMatchObject({
    source: { path: 'scenes/fixed.ts', source: clean },
  });
  await f.call('preview', { mode: 'frames', aspectRatio: '16:9', frameIndices: [0] });
  expect(f.capture.mock.lastCall?.[0]).toContain('<b>按钮</b>');
});

it('抽取待审帧使用已校验源码，磁盘上缺失的正式画面明确报错', async () => {
  const f = await openWork();
  const scene = await f.call('propose_custom_scene', {
    summary: '固定源码',
    fileName: 'frozen.ts',
    label: '画面',
    takeId: 'frozen',
    code: 'export function evalFrame() { return "<svg><text>ORIGINAL</text></svg>"; }',
  });
  const path = join(f.directory, scene.stagingPath);
  const original = readFileSync(path);
  const inspect = f.inspector.inspect.bind(f.inspector);
  const inspectSpy = vi.spyOn(f.inspector, 'inspect').mockImplementationOnce(async (...args) => {
    writeFileSync(
      path,
      'export function evalFrame() { return "<svg><text>SWAPPED</text></svg>"; }',
    );
    return inspect(...args);
  });
  // 真实导演常省略画幅：抽帧应按被抽作品画幅，而不是报参数校验失败。
  await f.call('preview', { mode: 'frames', frameIndices: [0], cardId: scene.card.cardId });
  expect(inspectSpy).toHaveBeenCalledOnce();
  expect(inspectSpy.mock.lastCall?.[1]).toMatchObject({ aspectRatio: '16:9' });
  expect(f.capture.mock.lastCall?.[0]).toContain('ORIGINAL');
  expect(f.capture.mock.lastCall?.[0]).not.toContain('SWAPPED');
  await expect(f.review(scene.card.cardId, 'accept')).rejects.toThrow('制卡后已变化');
  writeFileSync(path, original);
  await f.review(scene.card.cardId, 'accept');
  rmSync(join(f.directory, 'scenes/frozen.ts'));
  await expect(
    f.call('preview', { mode: 'frames', aspectRatio: '16:9', frameIndices: [0] }),
  ).rejects.toThrow('自定义画面无法抽帧');
});

it('暂存名跨会话保留，拒绝与删除只清理所属卡，清单 inode 保持不变', async () => {
  const f = await openWork();
  await f.command(narration('voice', '保留原导语。', 0, 60_000));
  const manifest = join(f.directory, 'linetest.json');
  const before = f.manifest();
  const inode = statSync(manifest).ino;
  const audio = join(f.directory, '.linetest/pending-audio');
  const scene = {
    summary: '重复名称',
    fileName: 'same.ts',
    takeId: 'example',
    label: '候选画面',
    code: 'export function evalFrame() { return "<svg/>"; }',
  };
  const first = await f.call('propose_custom_scene', scene);
  const firstConv = f.host.getSnapshot().session.activeConversationId;
  if (!firstConv) throw Error('缺少首个会话');
  await f.call('propose_narration', { mode: 'synthesize', clipIds: ['voice'] });
  const firstWav = readdirSync(audio)[0];
  if (!firstWav) throw Error('缺少待审配音');
  const firstPath = join(f.directory, first.stagingPath);
  const firstSource = join(f.root, 'temporarily-missing.ts');
  renameSync(firstPath, firstSource);

  await f.newConversation();
  const second = await f.call('propose_custom_scene', scene);
  expect(second.stagingPath).not.toBe(first.stagingPath);
  renameSync(firstSource, firstPath);
  await expect(
    f.call('propose_timeline_edit', {
      summary: '引用其他待审卡的暂存名',
      commands: first.card.commands,
      stagingScenePaths: [first.stagingPath],
    }),
  ).rejects.toThrow('暂存文件已关联待审卡');
  const secondNarration = SingleNarration.output.parse(
    await f.call('propose_narration', { mode: 'synthesize', clipIds: ['voice'] }),
  );
  const secondWav = readdirSync(audio).find((name) => name !== firstWav);
  if (!secondWav) throw Error('第二张配音卡须有独立暂存文件');
  await f.host.dispatch({ type: 'delete_conversation', conversationId: firstConv });
  expect(existsSync(firstPath)).toBe(false);
  expect(readdirSync(audio)).toEqual([secondWav]);
  const snapshots = join(f.directory, '.linetest/staged-snapshots');
  expect(readdirSync(snapshots)).toHaveLength(1);
  await f.review(second.card.cardId, 'reject');
  await f.review(secondNarration.card.cardId, 'reject');
  expect(readdirSync(audio)).toEqual([]);
  expect(readdirSync(snapshots)).toEqual([]);
  expect(readdirSync(join(f.directory, 'scenes/.staging'))).toEqual([]);
  expect(f.manifest()).toBe(before);
  expect(statSync(manifest).ino).toBe(inode);
});

it('模板按解析时间判断重叠，也拦截制卡后抢占的主画区间', async () => {
  const f = await openWork();
  await f.command([
    add(
      'voice',
      clip('voice', { kind: 'narration', text: '时间基准', words: [] }, 40_000, 80_000, {
        cues: [{ id: 'point', label: '切点', atTick: 2_000 }],
      }),
    ),
    add(
      'main',
      clip('anchored', primitive, 0, 20_000, {
        anchor: { targetClipId: 'voice', cueId: 'point', offsetTicks: 0 },
      }),
    ),
  ]);
  const input = { summary: '插入舞台', templateId: 'canvas_blueprint_orbit', startTick: 50_000 };
  await expect(f.call('propose_scene', { kind: 'template', ...input })).rejects.toThrow(
    '目标区间已占用',
  );
  expect(f.surface).not.toHaveBeenCalled();
  const { card, stagingPath } = SceneBranches.template.output.parse(
    await f.call('propose_scene', { kind: 'template', ...input, startTick: 62_000 }),
  );
  await f.command(add('main', clip('manual', primitive, 63_000, 64_000)));
  const before = f.manifest();
  await expect(f.review(card.cardId, 'accept')).rejects.toThrow('目标区间已占用');
  expect(f.manifest()).toBe(before);
  expect(existsSync(join(f.directory, stagingPath))).toBe(true);
});

it('片尾微音效截断到原片长，竖屏空结果区分未知片段、定稿和无需调整', async () => {
  const f = await openWork();
  await f.command([
    add('main', clip('full', primitive, 0, 60_000)),
    add(
      'overlay',
      clip('locked', primitive, 0, 30_000, { locks: { locked: true, elementIds: [] } }),
    ),
  ]);
  await expect(
    f.call('propose_auto_edit', { kind: 'portrait_reflow', clipIds: ['full', 'typo'] }),
  ).rejects.toThrow('找不到竖屏重排片段：typo');
  await expect(
    f.call('propose_auto_edit', { kind: 'portrait_reflow', clipIds: ['locked'] }),
  ).rejects.toThrow('片段已定稿锁定：locked（warningCount: 1）');
  await expect(
    f.call('propose_auto_edit', { kind: 'portrait_reflow', clipIds: ['full'] }),
  ).rejects.toThrow('无需调整（warningCount: 0）');
  const { card } = AutoEditBranches.audio_package.output.parse(
    await f.call('propose_auto_edit', {
      kind: 'audio_package',
      summary: '片尾轻响',
      sfx: [{ sfxId: 'pop', startTick: 59_900, gainDb: -6 }],
    }),
  );
  await f.review(card.cardId, 'accept');
  expect(f.work().tracks.find(({ kind }) => kind === 'audio')?.clips[0]).toMatchObject({
    range: { startTick: 59_900, endTick: 60_000 },
    effects: [{ range: { startTick: 0, endTick: 100 } }],
  });
  expect((await f.call('get_work_outline', {})).totalDurationTicks).toBe(60_000);
});

it.each(['auto', 'full_access'] as const)('%s 单句配音自动接受并可撤销', async (mode) => {
  const f = await openWork(mode);
  await f.command(narration('solo', '自动配音。', 0, 60_000));
  const before = f.manifest();
  const undoCount = f.host.getSnapshot().undoCount;
  const { card } = SingleNarration.output.parse(
    await f.call('propose_narration', { mode: 'synthesize', clipIds: ['solo'] }),
  );
  expect(card.status).toBe('accepted');
  expect(f.work().assets).toHaveLength(1);
  expect(f.host.getSnapshot().undoCount).toBe(undoCount + 1);
  await f.host.dispatch({ type: 'undo' });
  expect(f.manifest()).toBe(before);
});

it.each(['switch', 'trim', 'move'] as const)(
  '批量配音卡拒绝覆盖制卡后人工改动（%s）',
  async (operation) => {
    const f = await openWork();
    const first = clip(
      'voice-first',
      { kind: 'narration', text: '第一句。', words: [] },
      0,
      60_000,
    );
    const alternate = {
      id: 'manual',
      label: '人工候选',
      payload: { kind: 'narration' as const, text: '第一句。', words: [] },
    };
    await f.command([
      add('voice', { ...first, takes: [...first.takes, alternate] }),
      narration('voice-second', '第二句。', 60_000, 120_000),
      add('main', clip('visual', primitive, 0, 60_000)),
      add('main', clip('tail', primitive, 60_000, 120_000)),
    ]);
    const { card } = BatchNarration.output.parse(
      await f.call('propose_narration', {
        mode: 'synthesize',
        syncVisualTrack: true,
        clipIds: ['voice-first'],
      }),
    );
    const change: Record<typeof operation, WorkCommand> = {
      switch: { type: 'switch_take', clipId: 'voice-first', takeId: 'manual' },
      trim: {
        type: 'trim_clip',
        clipId: 'voice-second',
        range: { startTick: 60_000, endTick: 100_000 },
      },
      move: { type: 'move_clip', clipId: 'visual', trackId: 'main', startTick: 4_000 },
    };
    await f.command(change[operation]);
    const before = f.manifest();
    await expect(
      f.call('preview', {
        mode: 'frames',
        aspectRatio: '16:9',
        frameIndices: [0],
        cardId: card.cardId,
      }),
    ).rejects.toThrow('旁白原稿或时间轴已变更');
    for (const action of ['preview', 'accept'] as const)
      await expect(f.review(card.cardId, action)).rejects.toThrow('旁白原稿或时间轴已变更');
    expect(f.manifest()).toBe(before);
  },
);

it('批量配音拒绝造成片段、特效或原语动作的跨轨词锚失效', async () => {
  const f = await openWork();
  const word = (id: string, text: string, startTick: number) => ({
    id,
    text,
    startTick,
    endTick: startTick + 1_000,
  });
  const anchor = (cueId: string) => ({ targetClipId: 'voice', cueId, offsetTicks: 0 });
  await f.command([
    add(
      'voice',
      clip(
        'voice',
        {
          kind: 'narration',
          text: '新文本。',
          words: [
            word('lost-clip', '旧片段', 1_000),
            word('lost-fx', '旧特效', 2_000),
            word('lost-action', '旧动作', 3_000),
          ],
        },
        0,
        60_000,
      ),
    ),
    add('overlay', clip('anchored-clip', primitive, 0, 30_000, { anchor: anchor('lost-clip') })),
    add(
      'overlay',
      clip('with-effect', primitive, 0, 30_000, {
        effects: [
          {
            id: 'focus',
            kind: 'focus',
            region: { x: 0, y: 0, width: 1, height: 1 },
            range: { startTick: 0, endTick: 1_000 },
            dim: 0.5,
            anchor: anchor('lost-fx'),
          },
        ],
      }),
    ),
    add(
      'overlay',
      clip(
        'with-action',
        {
          ...primitive,
          actions: [
            {
              id: 'highlight',
              targetId: 'note',
              kind: 'highlight',
              timing: { anchor: anchor('lost-action') },
              durationTicks: 1_000,
            },
          ],
        },
        0,
        30_000,
      ),
    ),
    add(
      'overlay',
      clip('already-unresolved', primitive, 0, 30_000, { anchor: anchor('already-missing') }),
    ),
  ]);
  const before = f.manifest();
  await expect(
    f.call('propose_narration', { mode: 'synthesize', syncVisualTrack: false }),
  ).rejects.toThrow(
    /anchored-clip（词锚 lost-clip）.*with-effect（词锚 lost-fx）.*with-action（词锚 lost-action）/u,
  );
  expect(f.manifest()).toBe(before);
  expect(existsSync(join(f.directory, '.linetest/pending-audio'))).toBe(false);
});

it('批量合成首句失败未留下待审 WAV；中途部分失败保留已完成句子的修改卡并在接受时归档', async () => {
  const f = await openWork();
  await f.command([
    narration('a', '第一句。', 0, 60_000),
    narration('b', '第二句。', 60_000, 120_000),
  ]);
  const original = f.manifest();
  const pending = join(f.directory, '.linetest/pending-audio');
  f.synthesizer.mockRejectedValueOnce(new Error('首句合成失败'));
  await expect(f.call('propose_narration', { mode: 'synthesize' })).rejects.toThrow(
    '已完成 0 句，失败 1 句：a（首句合成失败）',
  );
  expect(existsSync(pending)).toBe(false);
  expect(f.manifest()).toBe(original);

  // 首句成功、第二句失败时保留第一句并产出待审修改卡，同时返回失败句子与原因。
  f.synthesizer.mockResolvedValueOnce(wave(12)).mockRejectedValueOnce(new Error('第二句合成失败'));
  const partial = BatchNarration.output.parse(
    await f.call('propose_narration', { mode: 'synthesize' }),
  );
  expect(partial.synthesizedClipIds).toEqual(['a']);
  expect(partial.failedClips).toEqual([{ clipId: 'b', reason: '第二句合成失败' }]);
  expect(partial.message).toContain('已完成 1 句，失败 1 句：b（第二句合成失败）');
  expect(readdirSync(pending)).toHaveLength(1);
  expect(readdirSync(join(f.directory, 'assets')).sort()).toEqual(['captures', 'generated']);
  await f.review(partial.card.cardId, 'accept');
  expect(readdirSync(pending)).toEqual([]);
  expect(f.work().assets).toHaveLength(1);

  // 接受第一句后再次不传 clipIds，默认自动续配剩余未配音的第二句。
  const rest = BatchNarration.output.parse(
    await f.call('propose_narration', { mode: 'synthesize' }),
  );
  expect(rest.synthesizedClipIds).toEqual(['b']);
  expect(rest.failedClips).toBeUndefined();
  await f.review(rest.card.cardId, 'accept');
  expect(readdirSync(pending)).toEqual([]);
  const assets = f.work().assets;
  expect(assets).toHaveLength(2);
  for (const { location } of assets) {
    expect(location.kind).toBe('archived');
    expect(existsSync(join(f.directory, location.path))).toBe(true);
  }
});

it('批量配音默认先补缺，全部有声后重配，定稿锁拦截主画和旁白', async () => {
  const f = await openWork();
  await f.command([
    add(
      'main',
      clip('locked-main', primitive, 0, 60_000, { locks: { locked: true, elementIds: [] } }),
    ),
    narration('a', '第一句。', 0, 60_000),
    narration('b', '第二句。', 120_000, 180_000),
    narration('locked-voice', '已定稿。', 480_000, 540_000),
    { type: 'lock_clip', clipId: 'locked-voice' },
  ]);
  const before = f.manifest();
  await expect(
    f.call('propose_narration', {
      mode: 'synthesize',
      syncVisualTrack: true,
      clipIds: ['locked-voice'],
    }),
  ).rejects.toThrow('已定稿');
  expect(f.synthesizer).not.toHaveBeenCalled();
  await expect(f.call('propose_narration', { mode: 'synthesize' })).rejects.toThrow(
    '主画同步受定稿锁阻挡，请先解锁片段：locked-main',
  );
  expect(f.manifest()).toBe(before);
  expect((await f.call('get_work_outline', {})).pendingCardCount).toBe(0);
  const first = BatchNarration.output.parse(
    await f.call('propose_narration', {
      mode: 'synthesize',
      clipIds: ['a'],
      syncVisualTrack: false,
    }),
  );
  expect(first.visualSynced).toBe(false);
  await f.review(first.card.cardId, 'accept');
  const missing = BatchNarration.output.parse(
    await f.call('propose_narration', { mode: 'synthesize', syncVisualTrack: false }),
  );
  expect(missing.synthesizedClipIds).toEqual(['b']);
  await f.review(missing.card.cardId, 'accept');
  const redo = BatchNarration.output.parse(
    await f.call('propose_narration', { mode: 'synthesize', syncVisualTrack: false }),
  );
  expect(redo.synthesizedClipIds).toEqual(['a', 'b']);
  expect(f.synthesizer.mock.calls.map(([text]) => text)).toEqual(['第一句。', '第二句。']);
});

it('批量配音从工作台取消后停止后续合成，保留原稿且没有待审卡', async () => {
  const f = await openWork();
  await f.command([
    narration('a', '第一句。', 0, 60_000),
    narration('b', '第二句。', 120_000, 180_000),
  ]);
  const before = f.manifest();
  let finishVoice = () => {};
  const pendingVoice = new Promise<ReturnType<typeof wave>>((resolve) => {
    finishVoice = () => resolve(wave());
  });
  f.synthesizer.mockReturnValueOnce(pendingVoice);
  const result = f.call('propose_narration', { mode: 'synthesize' });
  const cancelled = expect(result).rejects.toThrow('任务已取消');
  try {
    await vi.waitFor(() => expect(f.synthesizer).toHaveBeenCalledTimes(1));
    const job = f.host.getSnapshot().jobs.find(({ state }) => state.status === 'running');
    if (!job) throw Error('缺少运行中的批量配音任务');
    await f.host.dispatch({ type: 'cancel_job', jobId: job.id });
    await cancelled;
  } finally {
    finishVoice();
  }
  expect((await f.call('get_work_outline', {})).pendingCardCount).toBe(0);
  expect(f.synthesizer).toHaveBeenCalledTimes(1);
  expect(f.manifest()).toBe(before);
});

it('音频包装可待审试听和拒绝，接受时归档并复用既有授权，保持音效落点', async () => {
  const f = await openWork();
  const music = synthesizeBgmPreset('tech_pulse');
  writeFileSync(join(f.directory, 'assets/prior.wav'), music.wav);
  await f.command([
    add('main', clip('short', primitive, 0, 60_000)),
    {
      type: 'register_asset',
      asset: {
        id: 'prior',
        kind: 'audio',
        sha256: music.sha256,
        licenseStatus: 'restricted',
        durationTicks: music.durationTicks,
        location: { kind: 'archived', path: 'assets/prior.wav' },
      },
    },
  ]);
  const before = f.manifest();
  const undoCount = f.host.getSnapshot().undoCount;
  const audio = {
    summary: '短片声音包装',
    bgm: { presetId: 'tech_pulse', gainDb: -8 },
    sfx: [{ sfxId: 'pop', startTick: 12_000, trackId: 'audio', gainDb: -3 }],
    audioMix: { duckingEnabled: true, duckingGainDb: -14 },
  };
  const rejected = AutoEditBranches.audio_package.output.parse(
    await f.call('propose_auto_edit', { kind: 'audio_package', ...audio }),
  );
  expect(readdirSync(join(f.directory, 'assets/generated'))).toHaveLength(2);
  await f.review(rejected.card.cardId, 'reject');
  expect(readdirSync(join(f.directory, 'assets/generated'))).toEqual([]);
  const { card } = AutoEditBranches.audio_package.output.parse(
    await f.call('propose_auto_edit', { kind: 'audio_package', ...audio }),
  );
  expect(f.manifest()).toBe(before);
  await f.review(card.cardId, 'preview');
  const view = f.host.getSnapshot().view;
  if (view.status !== 'preview') throw Error('缺少音频包装试看');
  const preview = view.work.assets.find(({ id }) => id !== 'prior');
  if (!preview) throw Error('缺少暂存音效');
  const pop = synthesizeSfxPreset('pop');
  expect(Buffer.from((await f.host.readAsset(preview.id)).bytes)).toEqual(pop.wav);
  await f.review(card.cardId, 'accept');
  const saved = f.work();
  expect(saved.assets.find(({ id }) => id === 'prior')).toEqual(
    view.work.assets.find(({ id }) => id === 'prior'),
  );
  expect(saved.assets.find(({ id }) => id === 'prior')?.licenseStatus).toBe('restricted');
  expect(saved.assets.find(({ sha256 }) => sha256 === pop.sha256)?.location).toMatchObject({
    path: expect.stringMatching(/^assets\/generated\/audio-package-[a-f0-9]{64}\.wav$/u),
  });
  expect(readdirSync(join(f.directory, 'assets/generated'))).toHaveLength(1);
  const tracks = saved.tracks.filter(({ kind }) => kind === 'audio');
  expect(tracks).toHaveLength(2);
  expect(tracks[0]?.clips[0]).toMatchObject({
    range: { startTick: 0, endTick: 60_000 },
    takes: [{ payload: { assetId: 'prior', playback: { loop: true } } }],
    effects: [{ kind: 'gain', gainDb: -8 }],
  });
  expect(tracks[1]?.clips[0]).toMatchObject({
    range: { startTick: 12_000, endTick: 12_000 + pop.durationTicks },
    effects: [{ kind: 'gain', gainDb: -3 }],
  });
  expect(saved.audioMix).toEqual(audio.audioMix);
  expect(f.host.getSnapshot().undoCount).toBe(undoCount + 1);
  await f.host.dispatch({ type: 'undo' });
  expect(f.manifest()).toBe(before);
  await f.host.dispatch({ type: 'redo' });
  expect(Buffer.from((await f.host.readAsset(preview.id)).bytes)).toEqual(pop.wav);
});

it('两张待审音效卡争用同一轨道时拒绝冲突的接受', async () => {
  const f = await openWork();
  const input = { summary: '插入提示音', sfx: [{ sfxId: 'pop', startTick: 0 }] };
  const first = AutoEditBranches.audio_package.output.parse(
    await f.call('propose_auto_edit', { kind: 'audio_package', ...input }),
  );
  const next = AutoEditBranches.audio_package.output.parse(
    await f.call('propose_auto_edit', { kind: 'audio_package', ...input }),
  );
  await f.review(first.card.cardId, 'accept');
  const before = f.manifest();
  await expect(f.review(next.card.cardId, 'accept')).rejects.toThrow('音频轨道已被占用');
  expect(f.manifest()).toBe(before);
  await f.review(next.card.cardId, 'reject');
  expect(readdirSync(join(f.directory, 'assets/generated'))).toHaveLength(1);
});

it('自动模式下导演编辑沿宿主接受流程逐张落盘，并可逐步撤销', async () => {
  const f = await openWork('auto');
  const location = 'assets/captures/demo.mp4';
  writeFileSync(
    join(f.directory, 'assets/captures/demo.events.json'),
    JSON.stringify({
      schemaVersion: 1,
      fps: 30,
      durationTicks: 240_000,
      clicks: [],
      idleSpans: [{ startTick: 60_000, endTick: 120_000 }],
    }),
  );
  await f.command([
    {
      type: 'register_asset',
      asset: {
        id: 'recording',
        kind: 'video',
        sha256: '0'.repeat(64),
        licenseStatus: 'owned',
        durationTicks: 240_000,
        location: { kind: 'archived', path: location },
      },
    },
    add('main', clip('record', { kind: 'media', assetId: 'recording' }, 0, 240_000)),
    narration('read', '这是一句没有音频的长字幕。', 0, 60_000),
  ]);
  const initialUndo = f.host.getSnapshot().undoCount;
  const checkpoints = [f.manifest()];
  const checkAccepted = (card: { status: string }) => {
    expect(card.status).toBe('accepted');
    expect(f.manifest()).not.toBe(checkpoints.at(-1));
    checkpoints.push(f.manifest());
    expect(f.host.getSnapshot().undoCount).toBe(initialUndo + checkpoints.length - 1);
  };
  const pace = AutoEditBranches.silent_pacing.output.parse(
    await f.call('propose_auto_edit', { kind: 'silent_pacing', cpm: 360 }),
  );
  expect(pace.updatedClipCount).toBe(1);
  checkAccepted(pace.card);

  const portrait = AutoEditBranches.portrait_reflow.output.parse(
    await f.call('propose_auto_edit', {
      kind: 'portrait_reflow',
      clipIds: ['record'],
      defaultFit: 'blur_background',
    }),
  );
  expect(portrait.card.commands).toMatchObject([
    { type: 'set_transform', aspectRatio: '9:16', transform: { fit: 'blur_background' } },
  ]);
  expect(portrait.warningCount).toBeGreaterThanOrEqual(0);
  checkAccepted(portrait.card);

  const trim = AutoEditBranches.trim_capture_idles.output.parse(
    await f.call('propose_auto_edit', { kind: 'trim_capture_idles', clipId: 'record' }),
  );
  expect(trim.trimmedSpanCount).toBe(1);
  expect(f.work().tracks[0]?.clips.map(({ range }) => range)).toEqual([
    { startTick: 0, endTick: 60_000 },
    { startTick: 60_000, endTick: 180_000 },
  ]);
  checkAccepted(trim.card);

  const template = SceneBranches.template.output.parse(
    await f.call('propose_scene', {
      kind: 'template',
      summary: '新舞台',
      templateId: 'canvas_blueprint_orbit',
      startTick: 240_000,
    }),
  );
  expect(existsSync(join(f.directory, template.stagingPath))).toBe(false);
  checkAccepted(template.card);

  const speech = BatchNarration.output.parse(
    await f.call('propose_narration', { mode: 'synthesize', syncVisualTrack: false }),
  );
  checkAccepted(speech.card);
  const packaging = AutoEditBranches.audio_package.output.parse(
    await f.call('propose_auto_edit', {
      kind: 'audio_package',
      summary: '添加音效',
      sfx: [{ sfxId: 'pop', startTick: 0 }],
    }),
  );
  checkAccepted(packaging.card);
  for (const original of checkpoints.slice(0, -1).reverse()) {
    await f.host.dispatch({ type: 'undo' });
    expect(f.manifest()).toBe(original);
  }
});

it('真实导演工具链路：原位模板替换 → preview(frames) 投影抽帧 → 接受落盘并保留原 take', async () => {
  const f = await openWork();
  await f.command([
    add('main', clip('scene-formula', primitive, 0, 180_000)),
    add('overlay', clip('overlay-note', primitive, 30_000, 120_000)),
  ]);
  const before = f.manifest();

  // 1. 原位替换已有主画片段，无需先插片尾再 inspect_clip(path)
  const replaced = SceneBranches.template.output.parse(
    await f.call('propose_scene', {
      kind: 'template',
      summary: '原位替换为公式推演原理模板',
      clipId: 'scene-formula',
      templateId: 'principle_formula_stage',
      props: {
        title: '投机解码接受概率',
        lhs: 'P_{acc}(x) =',
        terms: [{ text: 'min(1, p(x) ÷ q(x))', note: '概率上限 100%', tone: 'accent' }],
        beats: [0.2, 1.0, 2.0],
      },
    }),
  );
  expect(replaced.card.status).toBe('pending');
  expect(replaced.card.commands.map((c) => c.type)).toEqual(['add_take', 'switch_take']);
  expect(existsSync(join(f.directory, replaced.stagingPath))).toBe(true);
  expect(f.manifest()).toBe(before);

  // 2. 用 preview(frames)(cardId) 抽取待审替换卡的投影帧，验证走暂存 canvas2d 表面且不污染正式作品
  const projection = PreviewBranches.frames.output.parse(
    await f.call('preview', {
      mode: 'frames',
      aspectRatio: '16:9',
      frameIndices: [15],
      cardId: replaced.card.cardId,
    }),
  );
  expect(f.surface.mock.lastCall?.[0]).toMatchObject({
    clipId: 'scene-formula',
    path: replaced.stagingPath,
  });
  expect(f.capture.mock.lastCall?.[0]).toContain('data-surface-runtime="canvas2d"');
  expect(projection.frames[0]?.image).toEqual({
    mimeType: 'image/png',
    data: png.toString('base64'),
  });
  expect(f.manifest()).toBe(before);

  // 3. 接受修改卡，验证转正到 scenes/、时间范围不变、保留原 take 且可撤销
  await f.review(replaced.card.cardId, 'accept');
  const promoted = replaced.stagingPath.replace('scenes/.staging/', 'scenes/');
  expect(existsSync(join(f.directory, replaced.stagingPath))).toBe(false);
  expect(existsSync(join(f.directory, promoted))).toBe(true);
  const targetClip = f.work().tracks[0]?.clips.find((c) => c.id === 'scene-formula');
  expect(targetClip?.range).toEqual({ startTick: 0, endTick: 180_000 });
  expect(targetClip?.takes).toHaveLength(2);
  expect(targetClip?.takes[0]?.id).toBe('old');
  const activeTake = targetClip?.takes.find((t) => t.id === targetClip.activeTakeId);
  expect(activeTake?.payload).toMatchObject({
    kind: 'custom_scene',
    path: promoted,
    runtime: 'canvas2d',
  });

  // 接受后正式作品直接抽帧也命中已转正的模板源码
  await f.call('preview', { mode: 'frames', aspectRatio: '16:9', frameIndices: [15] });
  expect(f.surface.mock.lastCall?.[0]).toMatchObject({
    clipId: 'scene-formula',
    path: promoted,
  });
});

/** 只替换 Electron 光栅化，走真实工具桥、混音、编码，解码小样音轨检查是否有声。 */
async function openAudioPreview() {
  assert(testFfmpeg);
  const ffmpeg = testFfmpeg;
  const exportWork = vi.fn<typeof exportWorkToMp4>(
    (work, preset, path, signal, progress, dir, options) =>
      exportWorkToMp4(work, preset, path, signal, progress, dir, {
        ...options,
        ffmpegPath: ffmpeg,
        rasterizer: () => ({
          async capture() {
            return png;
          },
          async captureRaw() {
            return Buffer.alloc(preset.widthPx * preset.heightPx * 4);
          },
          dispose() {},
        }),
      }),
  );
  const f = await openWork('approval_required', { exportWork });
  async function preview(cardId: string, includeAudio = true) {
    const result = PreviewBranches.video.output.parse(
      await f.call('preview', {
        mode: 'video',
        cardId,
        includeAudio,
        fps: 10,
        maxEdge: 320,
        endSec: 0.5,
      }),
    );
    if (includeAudio) {
      const samples = execFileSync(ffmpeg, [
        '-v',
        'error',
        '-i',
        join(f.directory, result.previewPath),
        '-map',
        '0:a:0',
        '-ac',
        '1',
        '-f',
        's16le',
        '-',
      ]);
      expect(samples.some((byte) => byte !== 0)).toBe(true);
    }
    return exportWork.mock.lastCall?.[6]?.resolvePreviewAudio;
  }
  return { ...f, preview };
}

it.skipIf(!testFfmpeg)(
  '带声小样只解析指定精剪卡的原声，拒绝跨卡、失效及指纹不符的草稿',
  async () => {
    const f = await openAudioPreview();
    const source = join(f.root, 'interview.mp4');
    makeAnalysisVideo(source);
    const transcribe = vi
      .spyOn(SpeechRecognitionService.prototype, 'transcribe')
      .mockResolvedValue(recognitionReply);
    try {
      await f.host.dispatch({ type: 'save_speech_recognition', config: localRecognition });
      await f.host.dispatch({ type: 'import_asset', filePath: source });
      const video = f.work().assets[0];
      assert(video);
      await vi.waitFor(
        () => expect(f.host.getSnapshot().assetAnalysis[video.id]?.transcriptStatus).toBe('done'),
        { timeout: 10000 },
      );
      const before = f.manifest();
      const propose = async () => {
        const { card } = AutoEditBranches.talking_head_cut.output.parse(
          await f.call('propose_auto_edit', {
            kind: 'talking_head_cut',
            summary: '精剪口播',
            assetId: video.id,
          }),
        );
        const command = card.commands.find((c) => c.type === 'add_clip' && c.trackId === 'voice');
        assert(command?.type === 'add_clip');
        const payload = command.clip.takes[0]?.payload;
        assert(payload?.kind === 'narration' && payload.assetId);
        return { cardId: card.cardId, id: payload.assetId };
      };
      const a = await propose();
      const b = await propose();
      await f.review(b.cardId, 'preview');
      const resolveDraft = await f.preview(a.cardId.slice(0, 8));
      assert(resolveDraft);
      const relative = '.linetest/pending-audio/' + a.id + '.wav';
      expect(resolveDraft(a.id)).toBe(relative);
      expect(() => resolveDraft(b.id)).toThrow('不属于');
      expect(f.host.getSnapshot().view).toMatchObject({ status: 'preview', cardId: b.cardId });
      writeFileSync(join(f.directory, relative), '损坏');
      await expect(f.preview(a.cardId)).rejects.toThrow('指纹');
      expect(await f.preview(a.cardId, false)).toBeUndefined();
      await f.call('preview', {
        mode: 'frames',
        cardId: a.cardId,
        frameIndices: [0],
        aspectRatio: '16:9',
      });
      await f.review(a.cardId, 'reject');
      expect(() => resolveDraft(a.id)).toThrow('待审');
      expect(f.manifest()).toBe(before);
      expect(
        readdirSync(join(f.directory, 'assets')).some((name) => name.startsWith('voice-extract-')),
      ).toBe(false);
    } finally {
      transcribe.mockRestore();
    }
  },
);

it.skipIf(!testFfmpeg)('配音、底乐、音效三种待审卡各自生成有声小样，不提前归档', async () => {
  const f = await openAudioPreview();
  f.synthesizer.mockResolvedValue(tone());
  await f.command(narration('line', '你好', 0, 60000));
  const before = f.manifest();
  const { card } = SingleNarration.output.parse(
    await f.call('propose_narration', { mode: 'synthesize', clipIds: ['line'] }),
  );
  await f.preview(card.cardId);
  for (const input of [
    { bgm: { presetId: 'tech_pulse' } },
    { sfx: [{ sfxId: 'pop', startTick: 0 }] },
  ]) {
    const { card } = AutoEditBranches.audio_package.output.parse(
      await f.call('propose_auto_edit', { kind: 'audio_package', summary: '声音包装', ...input }),
    );
    await f.preview(card.cardId);
  }
  expect(f.manifest()).toBe(before);
});

it.skipIf(!testFfmpeg)(
  '口播精剪经工具桥暂存、试看、回收、归档并导出声画同步的成片，词锚跟随采用旁白',
  async () => {
    assert(testFfmpeg);
    const ffmpeg = testFfmpeg;
    const f = await openWork();
    const path = join(f.root, 'talk.mov');
    // 镜头在 1 秒处由黑转白，人声用三种频率标识，既能探测切点也能识别误播的原片时间。
    execFileSync(ffmpeg, [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=black:s=96x64:r=30:d=1',
      '-f',
      'lavfi',
      '-i',
      'color=white:s=96x64:r=30:d=1',
      '-f',
      'lavfi',
      '-i',
      "aevalsrc='0.2*sin(2*PI*t*if(lt(t,0.4),440,if(lt(t,1.4),880,1320)))':s=48000:d=2",
      '-filter_complex',
      '[0:v][1:v]concat=n=2:v=1:a=0[v]',
      '-map',
      '[v]',
      '-map',
      '2:a',
      '-c:v',
      'mpeg4',
      '-c:a',
      'pcm_s16le',
      path,
    ]);
    const words = [
      { text: '开始', startTick: 0, endTick: 24000 },
      { text: '结束', startTick: 84000, endTick: 120000 },
    ];
    const transcribe = vi
      .spyOn(SpeechRecognitionService.prototype, 'transcribe')
      .mockResolvedValue({
        protocol: 'linetest-asr/1',
        segments: [{ text: '开始结束', startTick: 0, endTick: 120000, words }],
      });
    try {
      await f.host.dispatch({ type: 'import_asset', filePath: path });
      const video = f.work().assets[0];
      assert(video);
      const propose = async (supersedesCardId?: string) =>
        AutoEditBranches.talking_head_cut.output.parse(
          await f.call('propose_auto_edit', {
            kind: 'talking_head_cut',
            summary: '剪口播',
            assetId: video.id,
            keepPauseSeconds: 0.1,
            supersedesCardId,
          }),
        );
      await expect(propose()).rejects.toThrow('转写');
      await f.host.dispatch({
        type: 'save_speech_recognition',
        config: {
          driver: 'mcp',
          command: 'fixture',
          args: '',
          language: 'zh',
          toolName: 'transcribe_audio',
        },
      });
      await vi.waitFor(
        () => expect(f.host.getSnapshot().assetAnalysis[video.id]?.transcriptStatus).toBe('done'),
        { timeout: 10000 },
      );
      const before = f.manifest();
      const files = () => readdirSync(join(f.directory, 'assets'), { recursive: true }).sort();
      const originalFiles = files();
      const pending = join(f.directory, '.linetest/pending-audio');
      const draftOf = (result: Awaited<ReturnType<typeof propose>>) => {
        const clip = result.card.commands.find(
          (c) => c.type === 'add_clip' && c.trackId === 'voice',
        );
        assert(clip?.type === 'add_clip');
        const voice = clip.clip.takes[0]?.payload;
        assert(voice?.kind === 'narration' && voice.assetId);
        return voice.assetId;
      };
      const a = await propose(),
        aId = draftOf(a);
      expect(a).toMatchObject({
        keptSegmentCount: 2,
        removedPauseCount: 1,
        punchInCount: 0,
        originalDurationTicks: 120000,
        editedDurationTicks: 66000,
        savedDurationTicks: 54000,
        wordLevelAvailable: true,
      });
      expect(aId).toMatch(/^voice-extract-draft-/);
      expect(f.manifest()).toBe(before);
      expect(files()).toEqual(originalFiles);
      await expect(f.host.readAsset(aId)).rejects.toThrow();
      const b = await propose(),
        bId = draftOf(b);
      await f.review(a.card.cardId, 'preview');
      const wav = await f.host.readAsset(aId);
      expect(wav.mimeType).toBe('audio/wav');
      expect(Buffer.from(wav.bytes).equals(readFileSync(join(pending, aId + '.wav')))).toBe(true);
      await expect(f.host.readAsset(bId)).rejects.toThrow();
      await f.review(b.card.cardId, 'reject');
      expect(readdirSync(pending)).toEqual([aId + '.wav']);
      const c = await propose(a.card.cardId);
      expect(readdirSync(pending)).toEqual([draftOf(c) + '.wav']);
      await f.call('withdraw_change_card', { cardId: c.card.cardId, reason: '重新选句' });
      expect(readdirSync(pending)).toEqual([]);
      expect(f.manifest()).toBe(before);
      expect(files()).toEqual(originalFiles);

      const previousConversation = f.host.getSnapshot().session.activeConversationId;
      assert(previousConversation);
      await propose();
      await f.newConversation();
      await f.host.dispatch({ type: 'delete_conversation', conversationId: previousConversation });
      expect(readdirSync(pending)).toEqual([]);
      expect(f.manifest()).toBe(before);

      const d = await propose(),
        draft = draftOf(d),
        draftPath = join(pending, draft + '.wav');
      await f.review(d.card.cardId, 'preview');
      linkSync(draftPath, draftPath + '.link');
      await expect(f.host.readAsset(draft)).rejects.toThrow('单链接');
      await expect(f.review(d.card.cardId, 'accept')).rejects.toThrow('单链接');
      rmSync(draftPath + '.link');
      truncateSync(draftPath, 512 * 1024 * 1024 + 1);
      await expect(f.host.readAsset(draft)).rejects.toThrow('大小上限');
      await expect(f.review(d.card.cardId, 'accept')).rejects.toThrow('大小上限');
      writeFileSync(draftPath, '损坏');
      await expect(f.review(d.card.cardId, 'accept')).rejects.toThrow('指纹');
      expect(f.manifest()).toBe(before);
      writeFileSync(draftPath, wav.bytes);
      await f.review(d.card.cardId, 'accept');
      const accepted = f.work();
      const archived = accepted.assets.find((a) => a.kind === 'audio');
      assert(archived);
      expect(archived.location.path).toBe(
        'assets/voice-extract-' + archived.sha256.slice(0, 12) + '.wav',
      );
      expect(archived.licenseStatus).toBe('owned');
      expect(accepted.assets.find((a) => a.id === video.id)?.licenseStatus).toBe('unconfirmed');
      const reviewed = f.host
        .getSnapshot()
        .session.messages.flatMap((m) => m.items)
        .find((i) => i.kind === 'modification' && i.card.cardId === d.card.cardId);
      assert(reviewed?.kind === 'modification');
      expect(reviewed.card.status).toBe('accepted');
      expect(JSON.stringify(reviewed.card.commands)).not.toContain(draft);
      expect(readFileSync(join(f.directory, archived.location.path))).toEqual(
        Buffer.from(wav.bytes),
      );
      expect(readdirSync(pending)).toEqual([]);
      const voice = accepted.tracks.find((t) => t.kind === 'voice');
      expect(voice?.clips.map((c) => c.takes[0]?.payload)).toMatchObject([
        { assetId: archived.id, sourceRange: { startTick: 0, endTick: 27000 } },
        { assetId: archived.id, sourceRange: { startTick: 81000, endTick: 120000 } },
      ]);
      await f.host.dispatch({ type: 'undo' });
      expect(f.manifest()).toBe(before);
      await f.host.dispatch({ type: 'redo' });
      expect(f.work()).toEqual(accepted);
      const reused = await propose();
      const newer = await propose();
      await f.review(newer.card.cardId, 'accept');
      await expect(f.review(reused.card.cardId, 'accept')).rejects.toThrow('已被占用');
      await f.host.dispatch({ type: 'undo' });
      expect(draftOf(reused)).toBe(archived.id);
      expect(readdirSync(pending)).toEqual([]);
      await f.review(reused.card.cardId, 'reject');

      const out = await exportWorkToMp4(
        accepted,
        {
          aspectRatio: '16:9',
          widthPx: 96,
          heightPx: 64,
          fps: { numerator: 30, denominator: 1 },
          format: 'mp4',
        },
        join(f.root, 'cut.mp4'),
        new AbortController().signal,
        () => {},
        f.directory,
        {
          ffmpegPath: ffmpeg,
          rasterizer: () => ({
            // 仅替换 Electron 的 HTML 光栅化，保留生产解码器按 sourceRange 取得的真实视频帧。
            async capture(html) {
              const image = /data:image\/png;base64,([A-Za-z0-9+/=]+)/u.exec(html)?.[1];
              assert(image);
              return Buffer.from(image, 'base64');
            },
            dispose() {},
          }),
        },
      );
      // 容器与声画流的播放时长都应用 MP4 编辑列表，AAC 尾包填充样本不计入成片时长。
      const probe = join(dirname(ffmpeg), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
      const durations = execFileSync(
        probe,
        [
          '-v',
          'error',
          '-show_entries',
          'stream=duration:format=duration',
          '-of',
          'default=nw=1:nk=1',
          out,
        ],
        { encoding: 'utf8' },
      )
        .trim()
        .split(/\s+/u);
      expect(durations.map((s) => Math.round(Number(s) * 60000))).toEqual(
        Array(3).fill(d.editedDurationTicks),
      );
      const decode = (args: string[]) =>
        execFileSync(ffmpeg, ['-v', 'error', '-i', out, ...args, '-']);
      const frames = decode([
        '-map',
        '0:v:0',
        '-vf',
        'scale=1:1',
        '-pix_fmt',
        'gray',
        '-f',
        'rawvideo',
      ]);
      expect(frames.length * 2000).toBe(d.editedDurationTicks);
      expect(frames[10]).toBeLessThan(24);
      expect(frames[18]).toBeGreaterThan(230);
      const pcm = decode(['-map', '0:a:0', '-ac', '1', '-ar', '48000', '-f', 's16le']);
      function frequency(seconds: number) {
        let crossings = 0;
        for (let i = Math.round(seconds * 48000); i < Math.round(seconds * 48000) + 4800; i++)
          if (pcm.readInt16LE(i * 2) <= 0 && pcm.readInt16LE(i * 2 + 2) > 0) crossings++;
        return crossings * 10;
      }
      expect(Math.abs(frequency(0.1) - 440)).toBeLessThan(20);
      expect(Math.abs(frequency(0.7) - 1320)).toBeLessThan(20);
      const target = voice?.clips[1],
        payload = target?.takes[0]?.payload;
      assert(target && payload?.kind === 'narration' && payload.words[0]);
      const anchor = { targetClipId: target.id, cueId: payload.words[0].id, offsetTicks: 60 };
      const template = {
        summary: '词上插入模板',
        templateId: 'canvas_blueprint_orbit',
        trackId: 'overlay',
        durationTicks: 3000,
        anchor,
      };
      await expect(
        f.call('propose_scene', {
          kind: 'template',
          ...template,
          anchor: { ...anchor, cueId: 'missing' },
        }),
      ).rejects.toThrow('旁白词不存在');
      await expect(
        f.call('propose_scene', {
          kind: 'template',
          ...template,
          anchor: { ...anchor, offsetTicks: -120000 },
        }),
      ).rejects.toThrow('起点');
      const occupied = SceneBranches.template.output.parse(
        await f.call('propose_scene', { kind: 'template', ...template, startTick: 0 }),
      );
      await f.command(
        add(
          'overlay',
          clip(
            'locked-overlay',
            { kind: 'primitive_scene', objects: [], actions: [] },
            30000,
            34000,
            { locks: { locked: true, elementIds: [] } },
          ),
        ),
      );
      await expect(f.review(occupied.card.cardId, 'accept')).rejects.toThrow('定稿');
      await f.review(occupied.card.cardId, 'reject');
      await f.host.dispatch({ type: 'undo' });
      const overlay = SceneBranches.template.output.parse(
        await f.call('propose_scene', { kind: 'template', ...template }),
      );
      await f.review(overlay.card.cardId, 'accept');
      expect(f.work().tracks.find((t) => t.kind === 'overlay')?.clips[0]).toMatchObject({
        anchor,
        range: { startTick: 30060, endTick: 33060 },
      });
    } finally {
      transcribe.mockRestore();
    }
  },
  60000,
);

it.skipIf(!testFfmpeg)(
  '导演原位精剪在接受时一次替换与收拢；重开后复核源候选、后续片段与基线',
  async () => {
    const f = await openWork();
    const asr = vi.spyOn(SpeechRecognitionService.prototype, 'transcribe').mockResolvedValue({
      protocol: 'linetest-asr/1',
      segments: [{ text: '开场', startTick: 12000, endTick: 42000, words: [] }],
    });
    try {
      const path = join(f.root, 'replace.mp4');
      makeAnalysisVideo(path);
      await f.host.dispatch({
        type: 'save_speech_recognition',
        config: {
          driver: 'mcp',
          command: 'fixture',
          args: '',
          language: 'zh',
          toolName: 'transcribe_audio',
        },
      });
      await f.host.dispatch({ type: 'import_asset', filePath: path });
      const video = f.work().assets[0];
      assert(video);
      await vi.waitFor(
        () => expect(f.host.getSnapshot().assetAnalysis[video.id]?.transcriptStatus).toBe('done'),
        { timeout: 10000 },
      );
      const payload = { kind: 'media', stream: 'visual', assetId: video.id };
      await f.command([
        add('main', clip('original', payload, 10000, 130000)),
        add('main', clip('next', primitive, 130000, 170000)),
        add('overlay', clip('later', primitive, 140000, 180000)),
        {
          type: 'add_take',
          clipId: 'original',
          take: {
            id: 'other',
            label: '备用',
            payload: { kind: 'media', assetId: video.id, stream: 'visual' },
          },
        },
      ]);
      const before = f.manifest();
      const propose = async (replaceClipId?: string) =>
        AutoEditBranches.talking_head_cut.output.parse(
          await f.call('propose_auto_edit', {
            kind: 'talking_head_cut',
            summary: '口播精剪',
            assetId: video.id,
            replaceClipId,
          }),
        );
      const good = await propose('original');
      expect(good).toMatchObject({
        card: { status: 'pending' },
        replacedClipIds: ['original'],
        shiftedClipCount: 2,
        shiftDeltaTicks: -90000,
      });
      expect(f.manifest()).toBe(before);
      const stale = '原片或后续片段已变更，请重新生成精剪卡';
      for (const edit of [
        { type: 'switch_take', clipId: 'original', takeId: 'other' },
        { type: 'move_clip', clipId: 'next', trackId: 'main', startTick: 190000 },
        { type: 'lock_clip', clipId: 'later', elementId: 'note' },
        add('cue', clip('added', primitive, 170000, 180000)),
        {
          type: 'add_annotation',
          annotation: { id: 'added-note', atTick: 160000, text: '核对', status: 'open' },
        },
      ] satisfies WorkCommand[]) {
        await f.command(edit);
        const changed = f.manifest();
        await expect(f.review(good.card.cardId, 'preview')).rejects.toThrow(stale);
        await expect(f.review(good.card.cardId, 'accept')).rejects.toThrow(stale);
        expect(f.manifest()).toBe(changed);
        await f.host.dispatch({ type: 'undo' });
      }

      const append = await propose();
      expect(append).not.toHaveProperty('replacedClipIds');
      const badHash = await propose('original');
      const noConditions = await propose('original');
      await f.host.dispatch({ type: 'close_work' });
      // 旧追加卡没有替换指纹；分别模拟新卡指纹损坏及整行条件丢失。
      const db = new DatabaseSync(join(f.directory, '.linetest/index.sqlite'));
      try {
        expect(
          db
            .prepare(
              "SELECT json_type(entry,'$.talkingHead.replacementHash') AS value FROM card_conditions WHERE card_id=?",
            )
            .get(append.card.cardId)?.value,
        ).toBeNull();
        db.prepare(
          "UPDATE card_conditions SET entry=json_set(entry,'$.talkingHead.replacementHash','bad') WHERE card_id=?",
        ).run(badHash.card.cardId);
        db.prepare('DELETE FROM card_conditions WHERE card_id=?').run(noConditions.card.cardId);
      } finally {
        db.close();
      }
      await f.host.dispatch({ type: 'open_work', directory: f.directory });
      await f.review(append.card.cardId, 'preview');
      await f.host.dispatch({
        type: 'review_card',
        cardId: append.card.cardId,
        action: 'end_preview',
      });
      for (const card of [badHash, noConditions]) {
        await expect(f.review(card.card.cardId, 'preview')).rejects.toThrow(stale);
        await expect(f.review(card.card.cardId, 'accept')).rejects.toThrow(stale);
      }
      await f.review(good.card.cardId, 'preview');
      expect(f.manifest()).toBe(before);
      await f.review(good.card.cardId, 'accept');
      const clips = f.work().tracks.flatMap((t) => t.clips);
      expect(clips.some((c) => c.id === 'original')).toBe(false);
      const find = (id?: string) => clips.find((c) => c.id === id)?.range;
      expect(find(good.createdMainClipIds[0])).toEqual({ startTick: 10000, endTick: 40000 });
      expect(find(good.createdVoiceClipIds[0])).toEqual(find(good.createdMainClipIds[0]));
      expect(find('next')?.startTick).toBe(40000);
      expect(find('later')?.startTick).toBe(50000);
      await f.host.dispatch({ type: 'undo' });
      expect(f.manifest()).toBe(before);
    } finally {
      asr.mockRestore();
    }
  },
  60000,
);

it.skipIf(!testFfmpeg || process.platform === 'win32')(
  '口播抽取期间作品变更使提案失效，导演断线回收后台 FFmpeg',
  async () => {
    const f = await openWork();
    const asr = vi.spyOn(SpeechRecognitionService.prototype, 'transcribe').mockResolvedValue({
      protocol: 'linetest-asr/1',
      segments: [{ text: '第一句', startTick: 0, endTick: 12000, words: [] }],
    });
    const realExtract = voiceExtract.extractVideoVoice;
    const extracted = analysisGate(),
      resume = analysisGate();
    const spy = vi
      .spyOn(voiceExtract, 'extractVideoVoice')
      .mockImplementationOnce(async (...args) => {
        const audio = await realExtract(...args);
        extracted.resolve();
        await resume.promise;
        return audio;
      });
    try {
      const path = join(f.root, 'talk.mp4');
      makeAnalysisVideo(path);
      await f.host.dispatch({
        type: 'save_speech_recognition',
        config: {
          driver: 'mcp',
          command: 'fixture',
          args: '',
          language: 'zh',
          toolName: 'transcribe_audio',
        },
      });
      await f.host.dispatch({ type: 'import_asset', filePath: path });
      const video = f.work().assets[0];
      assert(video);
      await vi.waitFor(
        () => expect(f.host.getSnapshot().assetAnalysis[video.id]?.transcriptStatus).toBe('done'),
        { timeout: 10000 },
      );
      const propose = () =>
        f.call('propose_auto_edit', {
          kind: 'talking_head_cut',
          summary: '精剪',
          assetId: video.id,
        });
      const stale = expect(propose()).rejects.toThrow('作品已变化');
      await extracted.promise;
      await f.command({ type: 'set_aspect_ratio', aspectRatio: '9:16' });
      resume.resolve();
      await stale;
      const fake = fakeAnalysisBinary(f.root, 'hold');
      await f.host.dispatch({ type: 'set_ffmpeg_path', path: fake.command });
      const interrupted = propose().catch(() => undefined);
      const pid = await fake.pid();
      f.disconnect();
      await expectReaped(pid);
      await interrupted;
      expect(f.work().assets).toHaveLength(1);
      expect(existsSync(join(f.directory, '.linetest/pending-audio'))).toBe(false);
    } finally {
      resume.resolve();
      spy.mockRestore();
      asr.mockRestore();
    }
  },
  30000,
);

it.skipIf(!testFfmpeg)(
  '导演重试失败、不支持和关键帧损坏的分析，正常时不重排，全程不制卡',
  async () => {
    const f = await openWork();
    mockComposition();
    const path = join(f.root, 'retry.mp4');
    makeAnalysisVideo(path, false);
    const detect = vi
      .spyOn(analysisMedia, 'detectShots')
      .mockRejectedValueOnce(new Error('模拟失败'))
      .mockRejectedValueOnce(
        new analysisMedia.MediaAnalysisError('UNSUPPORTED_CODEC', '模拟不支持'),
      );
    try {
      await f.host.dispatch({ type: 'import_asset', filePath: path });
      const asset = f.work().assets[0];
      assert(asset);
      const manifest = f.manifest();
      const retry = () =>
        f.call('inspect_asset', {
          assetId: asset.id,
          retryAnalysis: true,
          include: { keyframes: false },
        });
      const waitFor = (status: string) =>
        vi.waitFor(
          () => expect(f.host.getSnapshot().assetAnalysis[asset.id]?.status).toBe(status),
          { timeout: 5000 },
        );
      await waitFor('failed');
      expect((await retry()).analysis.status).toBe('queued');
      await waitFor('unsupported');
      expect((await retry()).analysis.status).toBe('queued');
      await waitFor('done');
      expect(await retry()).toMatchObject({
        analysis: { status: 'done' },
        message: '分析正常，无需重试',
      });
      expect(detect).toHaveBeenCalledTimes(3);
      const frame = join(
        f.directory,
        '.linetest',
        'analysis',
        asset.sha256.slice(0, 16),
        'keyframes',
        'shot-0000.jpg',
      );
      writeFileSync(frame, 'damaged');
      expect((await retry()).analysis.status).toBe('queued');
      await waitFor('done');
      // 作品副本损坏时先用全局副本自愈；两处均不可用才重新切镜。
      expect(detect).toHaveBeenCalledTimes(3);
      expect((await f.call('inspect_asset', { assetId: asset.id })).contactSheet?.mimeType).toBe(
        'image/jpeg',
      );
      await f.host.dispatch({ type: 'clear_analysis_cache' });
      writeFileSync(frame, 'damaged again');
      expect((await retry()).analysis.status).toBe('queued');
      await waitFor('done');
      expect(detect).toHaveBeenCalledTimes(4);
      expect((await f.call('inspect_asset', { assetId: asset.id })).contactSheet?.mimeType).toBe(
        'image/jpeg',
      );
      expect(f.manifest()).toBe(manifest);
      expect((await f.call('get_work_outline', {})).pendingCardCount).toBe(0);
    } finally {
      detect.mockRestore();
    }
  },
);

it.skipIf(!testFfmpeg)('导演重试不代替逐素材云端同意，转写失败只允许本地补转写', async () => {
  const f = await openWork();
  const path = join(f.root, 'voice.wav');
  writeFileSync(path, tone());
  const asr = vi
    .spyOn(SpeechRecognitionService.prototype, 'transcribe')
    .mockRejectedValueOnce(new Error('模拟云端失败'))
    .mockResolvedValue(recognitionReply);
  try {
    await f.host.dispatch({
      type: 'configure_plugin',
      pluginId: 'openai_speech',
      enabled: true,
      settings: { baseUrl: 'https://asr.example.test', apiKey: 'synthetic-only' },
    });
    await f.host.dispatch({ type: 'import_asset', filePath: path });
    const asset = f.work().assets[0];
    assert(asset);
    const manifest = f.manifest();
    const retry = () => f.call('inspect_asset', { assetId: asset.id, retryAnalysis: true });
    const waitFor = (status: string) =>
      vi.waitFor(
        () => expect(f.host.getSnapshot().assetAnalysis[asset.id]?.transcriptStatus).toBe(status),
        { timeout: 5000 },
      );
    await waitFor('awaiting_consent');
    expect((await retry()).analysis.transcriptStatus).toBe('awaiting_consent');
    expect(asr).not.toHaveBeenCalled();
    await f.host.dispatch({ type: 'transcribe_asset', assetId: asset.id });
    await waitFor('failed');
    expect(await retry()).toMatchObject({
      analysis: { status: 'done', transcriptStatus: 'failed' },
      message: '重新转写需要用户确认发送到云端',
    });
    expect(asr).toHaveBeenCalledTimes(1);
    await f.host.dispatch({ type: 'save_speech_recognition', config: localRecognition });
    expect((await retry()).analysis.transcriptStatus).toBe('transcribing');
    await waitFor('done');
    expect(asr).toHaveBeenCalledTimes(2);
    expect(f.manifest()).toBe(manifest);
    expect((await f.call('get_work_outline', {})).pendingCardCount).toBe(0);
  } finally {
    asr.mockRestore();
  }
});

it.skipIf(!testFfmpeg)(
  '素材理解经真实工具桥读取：代理优先、原片 PTS、逐素材云端同意、拼图与台词检索',
  async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const proxy = vi.fn(async () => {
      await gate;
      return { status: 'unavailable' as const, reason: '本用例主动暂停代理生成' };
    });
    const f = await openWork('approval_required', { ensureVideoProxy: proxy });
    mockComposition();
    const path = join(f.root, 'external.mp4');
    makeAnalysisVideo(path);
    const calls = vi.spyOn(SpeechRecognitionService.prototype, 'transcribe').mockResolvedValue({
      protocol: 'linetest-asr/1',
      engine: { name: '测试识别', model: '/private/analysis-models/测试模型' },
      segments: [
        { startTick: 0, endTick: 24000, text: '前文', words: [] },
        {
          startTick: 24000,
          endTick: 60000,
          text: 'ＡＩ，剪 辑。',
          words: [{ startTick: 25000, endTick: 30000, text: 'ＡＩ' }],
        },
        { startTick: 60000, endTick: 90000, text: 'ai剪辑', words: [] },
      ],
    });
    try {
      await f.host.dispatch({ type: 'import_asset', filePath: path });
      const a = f.work().assets[0];
      assert(a);
      expect(a.location.kind).toBe('external');
      expect(f.work().tracks.every((t) => t.clips.length === 0)).toBe(true);
      const manifest = f.manifest();
      await vi.waitFor(() => expect(proxy).toHaveBeenCalled());
      const waiting = await f.call('inspect_asset', { assetId: a.id });
      expect(waiting.analysis.status).toBe('queued');
      expect(waiting).not.toHaveProperty('shots');
      const frames = await f.call('inspect_asset', {
        assetId: a.id,
        frameAtSec: [1.25, 0.05, 1.999],
      });
      assert(frames.sourceFrames);
      expect(frames.sourceFrames.map((f) => f.ptsSec)).toEqual([1.2, 0, 1.9]);
      const images = buildCompactMcpToolResult(frames);
      expect(images.content.filter((c) => c.type === 'image')).toHaveLength(3);
      for (const { image } of frames.sourceFrames) {
        expect(image.mimeType).toBe('image/jpeg');
        const size = parseJpegDimensions(Buffer.from(image.data, 'base64'));
        expect(Math.max(size.widthPx, size.heightPx)).toBeLessThanOrEqual(960);
        expect(JSON.stringify(images.structuredContent)).not.toContain(image.data);
      }
      expect(f.host.getSnapshot().assetAnalysis[a.id]?.status).toBe('queued');
      await expect(f.call('inspect_asset', { assetId: a.id, frameAtSec: [2] })).rejects.toThrow(
        '超出',
      );
      release();
      await vi.waitFor(
        () => expect(f.host.getSnapshot().assetAnalysis[a.id]?.status).toBe('done'),
        { timeout: 5000 },
      );
      expect(calls).not.toHaveBeenCalled();
      await f.host.dispatch({
        type: 'configure_plugin',
        pluginId: 'openai_speech',
        enabled: true,
        settings: { baseUrl: 'https://asr.example.test', apiKey: 'synthetic-only' },
      });
      await vi.waitFor(() =>
        expect(f.host.getSnapshot().assetAnalysis[a.id]?.transcriptStatus).toBe('awaiting_consent'),
      );
      expect(calls).not.toHaveBeenCalled();
      await f.host.dispatch({ type: 'transcribe_asset', assetId: a.id });
      await vi.waitFor(() =>
        expect(f.host.getSnapshot().assetAnalysis[a.id]?.transcriptStatus).toBe('done'),
      );
      expect(calls).toHaveBeenCalledTimes(1);
      const inspected = await f.call('inspect_asset', { assetId: a.id });
      const sheet = inspected.contactSheet;
      assert(sheet);
      const compact = buildCompactMcpToolResult(inspected);
      expect(compact.content.filter((c) => c.type === 'image')).toHaveLength(1);
      expect(JSON.stringify(compact.structuredContent)).not.toContain(sheet.data);
      expect(
        Math.max(...Object.values(parseJpegDimensions(Buffer.from(sheet.data, 'base64')))),
      ).toBeLessThanOrEqual(1280);
      expect(inspected.transcript?.engine).toEqual({ name: '测试识别', model: '测试模型' });
      expect(inspected.shots).toHaveLength(2);
      const rect = { x: 0, y: 0, width: 0.5, height: 0.5 };
      expect(inspected.shots?.[0]?.composition).toEqual({
        faceCount: 1,
        subjects: [{ ...rect, category: 'person' }],
        text: [rect],
        emptyArea: { ...rect, y: 0.5, width: 1 },
      });
      expect(inspected.shots?.map((shot) => shot.quality)).toEqual([
        { grade: 'bad', issues: ['dark', 'unusable'] },
        { grade: 'bad', issues: ['overexposed', 'unusable'] },
      ]);
      expect(inspected.shots?.[1]).toMatchObject({ startTick: 60000, startSec: 1, endSec: 2 });
      expect(inspected.transcript?.segments?.[1]).not.toHaveProperty('words');
      const withWords = await f.call('inspect_asset', {
        assetId: a.id,
        include: { keyframes: false, words: true },
      });
      expect(withWords.transcript?.segments?.[1]?.words).toHaveLength(1);
      expect(withWords).not.toHaveProperty('contactSheet');
      expect(f.manifest()).toBe(manifest);

      // 再登记一份不同指纹的有声素材，覆盖率只把已完成识别的原片计入分子。
      const wavePath = join(f.root, 'unconfirmed.wav');
      writeFileSync(wavePath, wave());
      await f.host.dispatch({ type: 'import_asset', filePath: wavePath });
      const search = await f.call('search_assets', { query: 'aI-剪辑', limit: 1 });
      expect(search).toMatchObject({
        coverage: '已转写 1 个素材 / 共 2 个视听素材',
        matches: [
          { assetId: a.id, segmentIndex: 1, startTick: 24000, before: '前文', after: 'ai剪辑' },
        ],
      });
      expect(
        (await f.call('search_assets', { query: 'ＡＩ，剪辑', assetIds: [a.id] })).matches.map(
          (m) => m.segmentIndex,
        ),
      ).toEqual([1, 2]);
      const { inventory: listed } = await f.call('get_work_outline', { includeAssets: true });
      assert(listed);
      expect(listed.assets[0]?.analysis).toMatchObject({ shotCount: 2, transcriptStatus: 'done' });
      const location = { path: basename(a.location.path), external: true };
      expect(inspected).toMatchObject(location);
      expect(search.matches[0]).toMatchObject(location);
      expect(listed.assets[0]?.location).toEqual({ kind: 'external', ...location });
      const exposed = JSON.stringify([
        listed,
        frames,
        inspected,
        search,
        listed.assets[0]?.analysis,
        f.host.getSnapshot().assetAnalysis,
      ]);
      for (const p of [a.location.path, f.root, '.linetest/analysis', 'keyframes/shot-'])
        expect(exposed).not.toContain(p);
      expect((await f.call('get_work_outline', {})).pendingCardCount).toBe(0);
    } finally {
      release();
      calls.mockRestore();
    }
  },
);

it
  .skipIf(!testFfmpeg || process.platform === 'win32')
  .each(['cancel_job', 'disconnect', 'close_work'] as const)(
  '原片抽帧遇到 %s 实际回收子进程',
  async (mode) => {
    const f = await openWork();
    const path = join(f.root, 'source.mp4');
    makeAnalysisVideo(path, false);
    await f.host.dispatch({ type: 'import_asset', filePath: path });
    const asset = f.work().assets[0];
    assert(asset);
    await vi.waitFor(
      () => expect(f.host.getSnapshot().assetAnalysis[asset.id]?.status).toBe('done'),
      { timeout: 5000 },
    );
    const fake = fakeAnalysisBinary(f.root, 'hold');
    await f.host.dispatch({ type: 'set_ffmpeg_path', path: fake.command });
    const response = f
      .call('inspect_asset', { assetId: asset.id, frameAtSec: [0] })
      .catch(() => undefined);
    const pid = await fake.pid();
    if (mode === 'cancel_job') {
      const job = f.host
        .getSnapshot()
        .jobs.find((j) => j.title === '抽取素材原片画面' && j.state.status === 'running');
      assert(job);
      await f.host.dispatch({ type: 'cancel_job', jobId: job.id });
    } else if (mode === 'disconnect') f.disconnect();
    else await f.host.dispatch({ type: 'close_work' });
    await expectReaped(pid);
    await response;
  },
);

it.skipIf(!testFfmpeg)('分析、原片抽帧与缓存命中共享媒体核验，直接读取登记路径', async () => {
  const hash = vi.fn(hashFileHandle);
  const gate = analysisGate();
  const proxy = vi.fn(async () => ({ status: 'unavailable' as const, reason: '测试代理' }));
  const f = await openWork('approval_required', { ensureVideoProxy: proxy, hashFileHandle: hash });
  const path = join(f.root, 'original.mp4');
  makeAnalysisVideo(path, false);
  const detect = vi.spyOn(analysisMedia, 'detectShots'),
    extract = vi.spyOn(analysisImages, 'extractSourceFrames');
  vi.mocked(mkdtemp).mockClear();
  try {
    await f.host.dispatch({ type: 'import_asset', filePath: path });
    const asset = f.work().assets[0];
    assert(asset);
    const state = () => f.host.getSnapshot().assetAnalysis[asset.id]?.status;
    await vi.waitFor(() => expect(state()).toBe('done'), { timeout: 5000 });
    expect(detect).toHaveBeenCalledTimes(1);
    expect(detect.mock.calls[0]?.[1]).toBe(realpathSync.native(path));
    await f.call('inspect_asset', { assetId: asset.id, frameAtSec: [0.3] });
    expect(extract.mock.calls[0]?.[1]).toBe(realpathSync.native(path));
    expect(hash).not.toHaveBeenCalled();
    await f.host.dispatch({ type: 'close_work' });
    proxy.mockImplementationOnce(async () => {
      await gate.promise;
      return { status: 'unavailable', reason: '测试代理' };
    });
    await f.host.dispatch({ type: 'open_work', directory: f.directory });
    await f.newConversation();
    expect(state()).toBe('queued');
    expect(hash).not.toHaveBeenCalled();
    await f.call('inspect_asset', { assetId: asset.id, frameAtSec: [0.3] });
    expect(hash).toHaveBeenCalledTimes(1);
    gate.resolve();
    await vi.waitFor(() => expect(state()).toBe('done'), { timeout: 5000 });
    await f.call('inspect_asset', { assetId: asset.id, frameAtSec: [0.3] });
    expect(hash).toHaveBeenCalledTimes(1);
    expect(detect).toHaveBeenCalledTimes(1);
    expect(
      vi
        .mocked(mkdtemp)
        .mock.calls.map(([prefix]) => String(prefix))
        .filter((prefix) => prefix.includes('linetest-analysis-source-')),
    ).toEqual([]);
  } finally {
    gate.resolve();
    detect.mockRestore();
    extract.mockRestore();
  }
});

it.skipIf(!testFfmpeg)('补转写和重排时仍可查镜头与台词，拼图损坏后自动或手动重建', async () => {
  const f = await openWork();
  const config = {
    driver: 'mcp' as const,
    command: 'fixture',
    args: '',
    language: 'zh' as const,
    toolName: 'transcribe_audio',
  };
  const reply = {
    protocol: 'linetest-asr/1' as const,
    segments: [{ text: '既有台词', startTick: 0, endTick: 12000, words: [] }],
  };
  const asr = vi.spyOn(SpeechRecognitionService.prototype, 'transcribe').mockResolvedValue(reply);
  const gate = analysisGate();
  try {
    await f.host.dispatch({ type: 'save_speech_recognition', config });
    const importVideo = async (name: string, seconds: number) => {
      const path = join(f.root, name);
      makeAnalysisVideo(path, true, seconds);
      await f.host.dispatch({ type: 'import_asset', filePath: path });
      const asset = f
        .work()
        .assets.find((item) => item.location.path === realpathSync.native(path));
      assert(asset);
      await vi.waitFor(
        () => expect(f.host.getSnapshot().assetAnalysis[asset.id]?.status).toBe('done'),
        { timeout: 5000 },
      );
      return asset;
    };
    const a = await importVideo('first.mp4', 2);
    await f.host.dispatch({ type: 'save_speech_recognition', config: { driver: 'openai_plugin' } });
    const b = await importVideo('second.mp4', 3);
    asr.mockImplementationOnce(async () => {
      await gate.promise;
      return reply;
    });
    await f.host.dispatch({ type: 'save_speech_recognition', config });
    const pending = await f.call('inspect_asset', { assetId: b.id, include: { keyframes: false } });
    expect(pending.analysis).toMatchObject({ status: 'done', transcriptStatus: 'transcribing' });
    expect(pending.shots).toHaveLength(2);
    const frame = join(
      f.directory,
      '.linetest',
      'analysis',
      a.sha256.slice(0, 16),
      'keyframes',
      'shot-0000.jpg',
    );
    rmSync(frame);
    const degraded = await f.call('inspect_asset', { assetId: a.id });
    expect(degraded.analysis).toMatchObject({
      status: 'queued',
      error: '关键帧拼图不可用，已重新排队分析',
    });
    expect(degraded.contactSheet).toBeUndefined();
    expect(degraded.shots).toHaveLength(2);
    expect(degraded.transcript?.segments?.[0]?.text).toBe('既有台词');
    const compact = buildCompactMcpToolResult(degraded);
    expect(compact.content.map((block) => block.type)).toEqual(['text']);
    expect(JSON.stringify(compact.content)).toContain('关键帧拼图不可用，已重新排队分析');
    const queued = await f.call('inspect_asset', { assetId: a.id, include: { keyframes: false } });
    expect(queued.analysis.status).toBe('queued');
    expect(queued.shots).toHaveLength(2);
    expect(
      (await f.call('search_assets', { query: '既有台词' })).matches.map((m) => m.assetId),
    ).toEqual([a.id]);
    gate.resolve();
    const recovered = () =>
      vi.waitFor(
        () => {
          expect(f.host.getSnapshot().assetAnalysis[a.id]?.status).toBe('done');
          expect(existsSync(frame)).toBe(true);
        },
        { timeout: 5000 },
      );
    await recovered();
    expect((await f.call('inspect_asset', { assetId: a.id })).contactSheet?.mimeType).toBe(
      'image/jpeg',
    );
    writeFileSync(frame, 'bad fingerprint');
    await f.host.dispatch({ type: 'retry_asset_analysis', assetId: a.id });
    await recovered();
    expect((await f.call('inspect_asset', { assetId: a.id })).contactSheet?.mimeType).toBe(
      'image/jpeg',
    );
  } finally {
    gate.resolve();
    asr.mockRestore();
  }
});
