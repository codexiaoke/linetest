import { removeProcessFixture } from '../../__tests__/fixtures/process-directory.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { expect, onTestFinished, vi } from 'vitest';
import { inspectActrigMotion } from '@linetest/scene-runtime';
import type { OffscreenControls } from '../../../offscreen/protocol.js';
import {
  ClipSchema,
  SpeechProfileSchema,
  VideoToolSchemas,
  WorkDocumentSchema,
  type AppConfig,
  type Clip,
  type VideoToolName,
  type WorkCommand,
} from '@linetest/contracts';
import * as composition from '../../domains/media/engine/shot-composition.js';
import { exportWorkToMp4 } from '../../domains/export/media-exporter.js';
import {
  OffscreenFrameInspector,
  type FrameRasterizer,
} from '../../domains/export/offscreen-renderer.js';
import { AppConfigStore } from '../../infra/config/config-store.js';
import { narrationPcm } from '../../infra/media/wav.js';
import { WorkbenchHostController } from '../../workbench/workbench-controller.js';
import {
  fixtureComposition,
  testFfmpeg,
} from '../../__tests__/fixtures/asset-analysis-fixtures.js';
import { applyFixture, reviewVersion, tone } from '../../__tests__/fixtures/media-fixtures.js';

export const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQMHAAAAEEAJGibWOuAAAAAElFTkSuQmCC',
  'base64',
);

export const tokenSecrets = [
  'private-key-123',
  'private-token-123',
  'private-header-123',
  'private-route',
  'private-query',
];

export const speechProfile = SpeechProfileSchema.parse({
  id: 'cloud-tts',
  driver: 'custom_http',
  baseUrl: 'https://speech.example.test/private-route?token=private-query',
  apiKey: tokenSecrets[0],
  accessToken: tokenSecrets[1],
  headers: { 'X-Private': tokenSecrets[2] },
  name: '配音 private-other-token',
});

export const primitive = {
  kind: 'primitive_scene',
  objects: [{ kind: 'callout_card', id: 'note', title: '待审画面', body: '核查竖屏安全区' }],
  actions: [],
};

export const localRecognition = { driver: 'mcp', command: 'fixture', language: 'zh' } as const;

export const alignedWords = [
  { text: '你好', startTick: 0, endTick: 24_000 },
  { text: '世界', startTick: 90_000, endTick: 120_000 },
];

export const recognitionReply = {
  protocol: 'linetest-asr/1' as const,
  segments: [{ text: '你好世界', startTick: 0, endTick: 120_000, words: alignedWords }],
};

export const baseRasterizer = () => {
  const capture = vi.fn<FrameRasterizer['capture']>().mockResolvedValue(png);
  const surface = vi.fn();
  const callPage: NonNullable<FrameRasterizer['callPage']> = async <
    Method extends keyof OffscreenControls,
  >(
    method: Method,
    ...args: Parameters<OffscreenControls[Method]>
  ): Promise<Awaited<ReturnType<OffscreenControls[Method]>>> => {
    if (method === 'measureHtmlLayout') {
      return { nodes: [], overflow: [] } as Awaited<ReturnType<OffscreenControls[Method]>>;
    }
    if (method === 'inspectActrigScene') {
      surface(...args);
      const [frame] = args as Parameters<OffscreenControls['inspectActrigScene']>;
      const input = frame.props.actrig;
      return (input === undefined ? [] : inspectActrigMotion(input)) as Awaited<
        ReturnType<OffscreenControls[Method]>
      >;
    }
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

export const wave = (sample = 0, seconds = 2) => {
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

export function mockComposition() {
  const compose = vi
    .spyOn(composition, 'analyzeShotComposition')
    .mockImplementation(fixtureComposition);
  onTestFinished(() => {
    compose.mockRestore();
  });
}

/** 合成 ACP 握手开放真实宿主工具套接字，生产端口负责权限、参数校验、卡片和落盘。 */
export async function openWork(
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
        driver: 'doubao_tts',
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
  const closeSockets: (() => void)[] = [];
  onTestFinished(async () => {
    for (const close of closeSockets.splice(0).reverse()) close();
    try {
      await host.close();
    } finally {
      await removeProcessFixture(root);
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
    closeSockets.push(() => {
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
  const outline = async () =>
    VideoToolSchemas.inspect_work.output.shape.outline
      .unwrap()
      .parse((await call('inspect_work', {})).outline);
  const edit = async (input: unknown) =>
    VideoToolSchemas.edit_timeline.output.options[0].parse(await call('edit_timeline', input));
  const media = async (input: unknown) =>
    VideoToolSchemas.inspect_media.output.options[0].parse(await call('inspect_media', input));
  const search = async (input: unknown) =>
    VideoToolSchemas.inspect_media.output.options[1].parse(await call('inspect_media', input));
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
    for (const item of Array.isArray(commands) ? commands : [commands]) applyFixture(host, item);
  };
  return {
    root,
    directory,
    host,
    synthesizer,
    ...rasterizer,
    call,
    outline,
    edit,
    media,
    search,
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

export type DirectorWorkFixture = Awaited<ReturnType<typeof openWork>>;

export function clip(
  id: string,
  payload: unknown,
  startTick: number,
  endTick: number,
  fields = {},
) {
  return ClipSchema.parse({
    id,
    title: id,
    range: { startTick, endTick },
    activeTakeId: 'old',
    takes: [{ id: 'old', label: '原稿', payload }],
    ...fields,
  });
}

export const add = (trackId: string, targetClip: Clip): WorkCommand => ({
  type: 'add_clip',
  trackId,
  clip: targetClip,
});

export const narration = (id: string, text: string, start: number, end: number, assetId?: string) =>
  add('voice', clip(id, { kind: 'narration', text, words: [], assetId }, start, end));

export async function importScreenshot(f: DirectorWorkFixture) {
  const filePath = join(f.root, '截图.png');
  writeFileSync(filePath, png);
  await f.host.dispatch({ type: 'import_asset', filePath });
  const asset = f.work().assets[0];
  assert(asset?.location.kind === 'external');
  return asset;
}

export async function recordedVoice(f: DirectorWorkFixture) {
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

/** 只替换 Electron 光栅化，走真实工具桥、混音、编码，解码小样音轨检查是否有声。 */
export async function openAudioPreview() {
  assert(testFfmpeg);
  const ffmpeg = testFfmpeg;
  const exportWork = vi.fn<typeof exportWorkToMp4>((work, workDirectory, preset, options) =>
    exportWorkToMp4(work, workDirectory, preset, {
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
    const result = VideoToolSchemas.preview_canvas.output.options[1].parse(
      await f.call('preview_canvas', {
        video: true,
        cardId,
        includeAudio,
        fps: 10,
        maxEdge: 320,
        rangeSec: [0, 0.5],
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
    return exportWork.mock.lastCall?.[3]?.resolvePreviewAudio;
  }
  return { ...f, preview };
}
