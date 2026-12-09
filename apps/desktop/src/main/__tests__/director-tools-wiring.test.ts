import { once } from 'node:events';
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  type VideoToolName,
  type WorkCommand,
} from '@linetest/contracts';
import { synthesizeBgmPreset } from '../bgm-synth.js';
import { AppConfigStore } from '../config-store.js';
import { OffscreenFrameInspector, type FrameRasterizer } from '../offscreen-renderer.js';
import { synthesizeSfxPreset } from '../sfx-synth.js';
import { WorkbenchHostController } from '../workbench-controller.js';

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
  name: '多云测试',
  driver: 'custom_http',
  baseUrl: 'https://speech.example.test/private-route?token=private-query',
  apiKey: tokenSecrets[0],
  accessToken: tokenSecrets[1],
  headers: { 'X-Private': tokenSecrets[2] },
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

const wave = (sample = 0) => {
  const size = 16_000 * 2;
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

/** 合成 ACP 握手开放真实宿主工具套接字，生产端口负责权限、参数校验、卡片和落盘。 */
async function openWork(mode: AppConfig['agentPermissionMode'] = 'approval_required') {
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
      .onRequest('initialize', () => ({ protocolVersion: PROTOCOL_VERSION }))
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
    speechProfiles: [speechProfile],
    activeSpeechProfileId: speechProfile.id,
    agentPermissionMode: mode,
    preferredAgent: { id: 'director-test', command: process.execPath, args: [script] },
  });
  const rasterizer = baseRasterizer();
  const synthesizer = vi.fn(async (text: string) => wave((text.codePointAt(0) ?? 0) % 32_768));
  const host = new WorkbenchHostController({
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
  await vi.waitFor(() => expect(host.getSnapshot().session.connection.status).toBe('ready'), {
    timeout: 8000,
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
  let callId = 0;
  async function call<Name extends VideoToolName>(name: Name, input: unknown) {
    const id = String(++callId);
    socket.write(JSON.stringify({ id, name, input }) + '\n');
    const response = await next();
    expect(response.id).toBe(id);
    if (response.error) throw Error(response.error);
    return VideoToolSchemas[name].output.parse(response.output) as ReturnType<
      (typeof VideoToolSchemas)[Name]['output']['parse']
    >;
  }
  const manifest = () => readFileSync(join(directory, 'linetest.json'), 'utf8');
  const work = () => WorkDocumentSchema.parse(JSON.parse(manifest()));
  const review = (cardId: string, action: 'accept' | 'preview' | 'reject') =>
    host.dispatch({ type: 'review_card', cardId, action });
  const command = async (commands: WorkCommand | WorkCommand[]) => {
    for (const command of Array.isArray(commands) ? commands : [commands])
      await host.dispatch({ type: 'command', command });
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

it('大纲给出作品、时长和待审状态，语音档只输出公开摘要', async () => {
  const f = await openWork();
  await f.command(narration('hello', '你好。', 0, 60_000));
  await f.call('propose_silent_pacing', {});
  const outline = await f.call('get_work_outline', {});
  expect(outline).toMatchObject({
    title: '导演工具工作区',
    totalDurationTicks: 60_000,
    pendingCardCount: 1,
  });
  expect(outline.tracks.find(({ id }) => id === 'voice')?.clips).toMatchObject([
    { id: 'hello', locked: false },
  ]);
  const listed = await f.call('list_assets', {});
  expect(listed).toMatchObject({
    assets: [],
    activeSpeechProfileId: speechProfile.id,
    speechProfiles: [
      {
        id: speechProfile.id,
        baseUrl: 'https://speech.example.test',
        configured: true,
        hasSecret: true,
      },
    ],
  });
  for (const secret of [...tokenSecrets, 'apiKey', 'accessToken', 'headers', 'X-Private'])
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
    expect(await f.call('read_custom_scene_source', { path })).toEqual({ path, source });
  }
  await expect(f.call('read_custom_scene_source', { path: 'scenes/missing.ts' })).rejects.toThrow(
    '文件不存在',
  );
  await expect(f.call('read_custom_scene_source', { path: 'scenes/link.ts' })).rejects.toThrow(
    '链接或越界',
  );
  await expect(
    f.call('read_custom_scene_source', { path: 'scenes/../outside.ts' }),
  ).rejects.toThrow();
  linkSync(outside, join(f.directory, 'scenes/hard.ts'));
  await expect(f.call('read_custom_scene_source', { path: 'scenes/hard.ts' })).rejects.toThrow(
    '独立源码文件',
  );
  expect(f.manifest()).toBe(before);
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
  const template = await f.call('propose_scene_template', {
    templateId: 'canvas_blueprint_orbit',
    summary: '加入舞台',
    startTick: 0,
  });
  expect(template.card.status).toBe('pending');
  expect(f.surface).toHaveBeenCalledTimes(2);
  const source = await f.call('read_custom_scene_source', { path: template.stagingPath });
  expect(source.source).toContain('renderFrame');
  const input = { aspectRatio: '16:9', frameIndices: [0] };
  const projection = await f.call('inspect_frames', { ...input, cardId: template.card.cardId });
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
  await f.call('inspect_frames', input);
  expect(f.capture.mock.lastCall?.[0]).not.toContain('data-surface-runtime');
  expect(f.manifest()).toBe(before);
  await expect(f.call('inspect_frames', { ...input, cardId: 'missing' })).rejects.toThrow(
    '修改卡不存在',
  );
  await f.review(template.card.cardId, 'accept');
  const promoted = template.stagingPath.replace('scenes/.staging/', 'scenes/');
  expect(existsSync(join(f.directory, template.stagingPath))).toBe(false);
  expect(readFileSync(join(f.directory, promoted), 'utf8')).toBe(source.source);
  expect(f.manifest()).toContain(promoted);
  await expect(
    f.call('inspect_frames', { ...input, cardId: template.card.cardId }),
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
  const result = await f.call('batch_synthesize_narration', {
    clipIds: ['b', 'a'],
    syncVisualTrack: true,
  });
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
  await expect(f.call('batch_synthesize_narration', { clipIds: ['locked-voice'] })).rejects.toThrow(
    '已定稿',
  );
  expect(f.synthesizer).not.toHaveBeenCalled();
  await expect(f.call('batch_synthesize_narration', {})).rejects.toThrow(
    '主画同步受定稿锁阻挡，请先解锁片段：locked-main',
  );
  expect(f.manifest()).toBe(before);
  expect((await f.call('get_work_outline', {})).pendingCardCount).toBe(0);
  const first = await f.call('batch_synthesize_narration', {
    clipIds: ['a'],
    syncVisualTrack: false,
  });
  expect(first.visualSynced).toBe(false);
  await f.review(first.card.cardId, 'accept');
  const missing = await f.call('batch_synthesize_narration', { syncVisualTrack: false });
  expect(missing.synthesizedClipIds).toEqual(['b']);
  await f.review(missing.card.cardId, 'accept');
  const redo = await f.call('batch_synthesize_narration', { syncVisualTrack: false });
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
  const result = f.call('batch_synthesize_narration', {});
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
  const rejected = await f.call('propose_audio_package', audio);
  expect(readdirSync(join(f.directory, 'assets/generated'))).toHaveLength(2);
  await f.review(rejected.card.cardId, 'reject');
  expect(readdirSync(join(f.directory, 'assets/generated'))).toEqual([]);
  const { card } = await f.call('propose_audio_package', audio);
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
  const first = await f.call('propose_audio_package', input);
  const next = await f.call('propose_audio_package', input);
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
  const pace = await f.call('propose_silent_pacing', { cpm: 360 });
  expect(pace.updatedClipCount).toBe(1);
  checkAccepted(pace.card);

  const portrait = await f.call('propose_portrait_reflow', {
    clipIds: ['record'],
    defaultFit: 'blur_background',
  });
  expect(portrait.card.commands).toMatchObject([
    { type: 'set_transform', aspectRatio: '9:16', transform: { fit: 'blur_background' } },
  ]);
  expect(portrait.warningCount).toBeGreaterThanOrEqual(0);
  checkAccepted(portrait.card);

  const trim = await f.call('propose_trim_capture_idles', { clipId: 'record' });
  expect(trim.trimmedSpanCount).toBe(1);
  expect(f.work().tracks[0]?.clips.map(({ range }) => range)).toEqual([
    { startTick: 0, endTick: 60_000 },
    { startTick: 60_000, endTick: 180_000 },
  ]);
  checkAccepted(trim.card);

  const template = await f.call('propose_scene_template', {
    summary: '新舞台',
    templateId: 'canvas_blueprint_orbit',
    startTick: 240_000,
  });
  expect(existsSync(join(f.directory, template.stagingPath))).toBe(false);
  checkAccepted(template.card);

  const speech = await f.call('batch_synthesize_narration', { syncVisualTrack: false });
  checkAccepted(speech.card);
  const packaging = await f.call('propose_audio_package', {
    summary: '添加音效',
    sfx: [{ sfxId: 'pop', startTick: 0 }],
  });
  checkAccepted(packaging.card);
  for (const original of checkpoints.slice(0, -1).reverse()) {
    await f.host.dispatch({ type: 'undo' });
    expect(f.manifest()).toBe(original);
  }
});
