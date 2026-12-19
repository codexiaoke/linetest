import { waitForVideo } from '../../__tests__/fixtures/director-export.js';
import { ingestAsset } from '../../domains/media/ingest/asset-ingest.js';
import { writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VideoToolSchemas } from '@linetest/contracts';
import { JobQueue } from '../../infra/job-queue.js';
import { buildContactSheetHtml } from '../../domains/export/offscreen-renderer.js';
import { coreDomain } from '../../infra/ports.js';
import { SessionLog } from '../../domains/work/storage/session-log.js';
import { stripToolOutputImages } from '../acp/acp-stream-utils.js';
import { videoTool } from '../video-tools/video-tools.js';
import { WorkEditor } from '../../domains/work/editor/work-editor.js';
import { WorkRepository } from '../../domains/work/storage/work-repository.js';

// 1x1 像素合法 PNG，避免依赖真实文件或网络。
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
  'base64',
);

const tempDirs: string[] = [];
const repos: WorkRepository[] = [];

function createTempWork() {
  const dir = mkdtempSync(join(tmpdir(), 'linetest-media-tools-'));
  tempDirs.push(dir);
  const work = coreDomain.create('素材工具测试作品', '16:9');
  const repo = WorkRepository.create(dir, work);
  repos.push(repo);
  const log = new SessionLog(repo.index, () => {});
  const editor = new WorkEditor(repo, log, coreDomain, () => {});
  const queue = new JobQueue();
  return { dir, repo, editor, queue };
}

const dummyInspector = {
  inspect: vi.fn(),
};

afterEach(() => {
  while (repos.length) repos.pop()?.close();
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('阶段 P2：拼图顶栏零遮挡与素材引入/生图闭环', () => {
  it('buildContactSheetHtml 将时间码放进独立顶栏，视频画面完全位于顶栏下方', () => {
    const html = buildContactSheetHtml(
      [
        { frameIndex: 0, dataUrl: 'data:image/png;base64,AAA', label: '00:00.0 · #0' },
        { frameIndex: 45, dataUrl: 'data:image/png;base64,BBB', label: '00:01.5 · #45' },
        { frameIndex: 90, dataUrl: 'data:image/png;base64,CCC', label: '00:03.0 · #90' },
        { frameIndex: 135, dataUrl: 'data:image/png;base64,DDD', label: '00:04.5 · #135' },
      ],
      { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 },
    );
    const dividerMatch = html.match(/<line x1="2" y1="(\d+)" x2="\d+" y2="(\d+)"/);
    const imageMatch = html.match(/<image href="data:image\/png;base64,AAA" x="2" y="(\d+)"/);
    expect(dividerMatch).not.toBeNull();
    expect(imageMatch).not.toBeNull();
    const headerBottom = Number(dividerMatch?.[1]);
    const imageTop = Number(imageMatch?.[1]);
    expect(headerBottom).toBeGreaterThanOrEqual(28);
    expect(imageTop).toBeGreaterThan(headerBottom);
    expect(html).toContain('00:01.5 · #45');
  });

  it('inspect_work(includeAssets) 返回素材源与生图插件公开摘要且不含任何密钥字段', async () => {
    const { editor, queue } = createTempWork();
    const result = VideoToolSchemas.inspect_work.output.parse(
      await videoTool({
        editor,
        queue,
        frames: dummyInspector,
        name: 'inspect_work',
        input: { includeAssets: true },
        request: new AbortController().signal,
        services: {
          mediaPlugins: () => ({
            mediaSources: [
              {
                id: 'pexels_stock_media',
                name: 'Pexels 素材检索',
                kind: 'media_source',
                enabled: true,
                configured: true,
                tools: ['search_stock_media'],
              },
            ],
            generativePlugins: [
              {
                id: 'openai_image_gen',
                name: 'OpenAI 兼容图片生成',
                kind: 'generative_media',
                enabled: true,
                configured: true,
                tools: ['generate_image'],
              },
            ],
          }),
        },
      }),
    ).outline;
    if (!result?.inventory) throw new Error('缺少素材清单');
    expect(result.inventory.speechEngine).toEqual({
      provider: 'unconfigured',
      label: '未配置配音服务',
      configured: false,
    });
    expect(result.inventory.mediaSources).toHaveLength(1);
    expect(result.inventory.mediaSources[0]?.id).toBe('pexels_stock_media');
    expect(result.inventory.generativePlugins).toHaveLength(1);
    expect(result.inventory.generativePlugins[0]?.id).toBe('openai_image_gen');
    expect(JSON.stringify(result)).not.toContain('apiKey');
  });

  it('插件素材只入库，重复读取复用同一素材', async () => {
    const { dir, editor, queue } = createTempWork();
    const fetchPluginMedia = vi.fn(async () => ({
      kind: 'image' as const,
      filename: 'pexels-photo-42.png',
      bytes: new Uint8Array(TINY_PNG),
    }));
    const read = async () =>
      VideoToolSchemas.inspect_media.output.options[2].parse(
        await videoTool({
          editor,
          queue,
          frames: dummyInspector,
          name: 'inspect_media',
          input: {
            importFrom: { source: 'plugin', pluginId: 'pexels_stock_media', itemId: 'image:42' },
          },
          request: new AbortController().signal,
          services: { fetchPluginMedia },
        }),
      );
    const first = await read();
    expect(first).toMatchObject({ kind: 'image', deduplicated: false });
    expect(first).not.toHaveProperty('card');
    expect(first.path).toMatch(/^assets\/generated\//);
    expect(existsSync(join(dir, first.path ?? ''))).toBe(true);
    expect(await read()).toMatchObject({ assetId: first.assetId, deduplicated: true });
    expect(editor.repo.work.assets).toHaveLength(1);
    expect(editor.repo.index.pendingCards()).toEqual([]);
  });
  it('inspect_media(generate) 原子归档生成图片、返回压缩缩略图且不自动入轨', async () => {
    const { dir, editor, queue } = createTempWork();
    const generatePluginImage = vi.fn(async () => ({
      kind: 'image' as const,
      filename: 'hero-cover.png',
      bytes: new Uint8Array(TINY_PNG),
    }));
    const encodeThumbnail = vi.fn(async () => ({
      mimeType: 'image/jpeg' as const,
      data: 'Y29tcGFjdC10aHVtYg==',
    }));

    const out = (await videoTool({
      editor,
      queue,
      frames: dummyInspector,
      name: 'inspect_media',
      input: { importFrom: { source: 'generate', prompt: '深空 GPU 芯片电路蓝图' } },
      request: new AbortController().signal,
      services: { generatePluginImage, encodeThumbnail },
    })) as ReturnType<(typeof VideoToolSchemas.inspect_media.output.options)[2]['parse']>;

    expect(generatePluginImage).toHaveBeenCalledWith(
      undefined,
      '深空 GPU 芯片电路蓝图',
      expect.any(AbortSignal),
    );
    expect(encodeThumbnail).toHaveBeenCalledTimes(1);
    expect(out.deduplicated).toBe(false);
    expect(out.thumbnail).toEqual({ mimeType: 'image/jpeg', data: 'Y29tcGFjdC10aHVtYg==' });
    expect(stripToolOutputImages('inspect_media', out)).not.toHaveProperty('thumbnail');
    expect(out).not.toHaveProperty('card');
    expect(existsSync(join(dir, out.path ?? ''))).toBe(true);
  });
});

it('外部原件去重后素材清单、插件导入、生图和导出预检只显示文件名，磁盘登记保持原样', async () => {
  const { dir, editor, queue, repo } = createTempWork();
  const root = mkdtempSync(join(tmpdir(), 'lt private user-'));
  tempDirs.push(root);
  const path = join(root, '原始 图片.png');
  writeFileSync(path, TINY_PNG);
  const { asset, commands } = await ingestAsset(dir, repo.work, path, {
    type: 'import_asset',
    insertAtTick: 0,
    trackId: 'overlay',
  });
  editor.command(commands);
  const location = { path: '原始 图片.png', external: true };
  const signal = new AbortController().signal;
  const inventory = await videoTool({
    editor,
    queue,
    frames: dummyInspector,
    name: 'inspect_work',
    input: { includeAssets: true },
    request: signal,
  });
  expect(inventory).toMatchObject({
    outline: { inventory: { assets: [{ location: { kind: 'external', ...location } }] } },
  });
  const media = async () => ({ kind: 'image' as const, filename: 'copy.png', bytes: TINY_PNG });
  for (const input of [
    { source: 'generate', prompt: '合成测试' },
    { source: 'plugin', pluginId: 'test', itemId: 'photo' },
  ]) {
    const output = await videoTool({
      editor,
      queue,
      frames: dummyInspector,
      name: 'inspect_media',
      input: { importFrom: input },
      request: signal,
      services: {
        fetchPluginMedia: media,
        generatePluginImage: media,
        encodeThumbnail: async () => ({ mimeType: 'image/png', data: TINY_PNG.toString('base64') }),
      },
    });
    expect(output).toMatchObject({
      assetId: asset.id,
      deduplicated: true,
      externalFileName: location.path,
    });
    expect(JSON.stringify(output)).not.toContain(root);
  }
  const preflight = () =>
    videoTool({
      editor,
      queue,
      frames: dummyInspector,
      name: 'export_work',
      input: { kind: 'preflight' },
      request: signal,
    });
  expect(repo.work.assets[0]?.licenseStatus).toBe('owned');
  expect(await preflight()).toMatchObject({ ok: true, issues: [] });
  editor.command([{ type: 'update_asset', asset: { ...asset, licenseStatus: 'unconfirmed' } }]);
  expect(await preflight()).toMatchObject({
    issues: [
      {
        message: '有 1 个素材还没标注来源（自己拍的可以忽略），不影响导出',
        fileNames: ['原始 图片.png'],
      },
    ],
  });
  rmSync(path);
  await expect(
    waitForVideo(
      (input) =>
        videoTool({
          editor,
          queue,
          frames: dummyInspector,
          name: 'export_work',
          input,
          request: signal,
          services: {
            exportWork: async () => {
              throw new Error('预检应先阻断');
            },
          },
        }),
      { kind: 'video' },
    ),
  ).rejects.toThrow(/素材文件缺失：原始 图片.png$/);
  expect(JSON.stringify([inventory, await preflight()])).not.toContain(root);
  expect(repo.work.assets[0]?.location).toEqual(asset.location);
});

it('没有语音配置时仍可按顺序创建文稿，回执提示未配音', async () => {
  const { editor, queue } = createTempWork();
  const result = VideoToolSchemas.speak_narration.output.parse(
    await videoTool({
      editor,
      queue,
      frames: dummyInspector,
      name: 'speak_narration',
      input: { items: [{ text: '第一句。' }, { text: '收尾。' }] },
      request: new AbortController().signal,
    }),
  );
  expect(result.message).toContain('未配置配音引擎');
  expect(result.synthesizedClipIds).toBeUndefined();
  editor.review(result.card.cardId, 'accept');
  const clips = editor.repo.work.tracks.find((t) => t.kind === 'voice')?.clips;
  expect(clips?.map((c) => c.id)).toEqual(result.clipIds);
  expect(clips?.[1]?.range.startTick).toBe(clips?.[0]?.range.endTick);
  expect(editor.repo.work.assets).toEqual([]);
});

it('批量导入串行读取最新作品，授权本地、插件和生成可混排，同批重复素材只登记一次', async () => {
  const { dir, editor, queue, repo } = createTempWork();
  const relativePath = '本地.png';
  const absolutePath = join(dir, relativePath);
  writeFileSync(absolutePath, TINY_PNG);
  const order: string[] = [];
  const plugin = { source: 'plugin', pluginId: 'wikimedia_commons_media', itemId: 'page:42' };
  const output = VideoToolSchemas.inspect_media.output.options[3].parse(
    await videoTool({
      editor,
      queue,
      frames: dummyInspector,
      name: 'inspect_media',
      input: {
        importFrom: [
          { source: 'local', folderId: 'local', relativePath },
          plugin,
          { source: 'generate', prompt: '山峰' },
          plugin,
        ],
      },
      request: new AbortController().signal,
      services: {
        resolveAuthorizedFile: (id, path) => {
          order.push(id + ' ' + path);
          return {
            folder: { id, name: '本地目录', path: dir, source: 'work' },
            relativePath: path,
            absolutePath,
          };
        },
        fetchPluginMedia: async (id, itemId) => {
          order.push([id, itemId, repo.work.assets.length].join(' '));
          return {
            kind: 'image',
            filename: 'wiki.png',
            bytes: Buffer.concat([TINY_PNG, Buffer.from('wiki')]),
          };
        },
        generatePluginImage: async (_, prompt) => {
          order.push([prompt, repo.work.assets.length].join(' '));
          return {
            kind: 'image',
            filename: 'new.png',
            bytes: Buffer.concat([TINY_PNG, Buffer.from('generated')]),
          };
        },
        encodeThumbnail: async () => ({ mimeType: 'image/jpeg', data: 'QUJD' }),
      },
    }),
  );
  expect(order).toEqual([
    'local 本地.png',
    'wikimedia_commons_media page:42 1',
    '山峰 2',
    'wikimedia_commons_media page:42 3',
  ]);
  expect(output.items).toMatchObject([
    { externalFileName: relativePath, deduplicated: false },
    { deduplicated: false },
    { deduplicated: false, thumbnail: { data: 'QUJD' } },
    { deduplicated: true, assetId: output.items[1]?.assetId },
  ]);
  expect(repo.work.assets).toHaveLength(3);
  expect(repo.index.pendingCards()).toEqual([]);
  expect(JSON.stringify(stripToolOutputImages('inspect_media', output))).not.toContain('QUJD');
  expect(JSON.stringify(output)).not.toContain(dir);
});

it('批次整体验参后才开始下载，失败保留已登记项并停止后续请求', async () => {
  const { editor, queue, repo } = createTempWork();
  const source = { source: 'plugin', pluginId: 'pexels_stock_media', itemId: 'image:42' };
  const fetchPluginMedia = vi.fn(async (_pluginId: string, itemId: string) => {
    if (itemId === 'image:43') throw Error('原件不可用');
    return { kind: 'image' as const, filename: 'a.png', bytes: TINY_PNG };
  });
  const run = (items: object[]) =>
    videoTool({
      editor,
      queue,
      frames: dummyInspector,
      name: 'inspect_media',
      input: { importFrom: { source: 'batch', items } },
      request: new AbortController().signal,
      services: { fetchPluginMedia },
    });
  await expect(run(Array.from({ length: 9 }, () => source))).rejects.toThrow('参数校验');
  expect(fetchPluginMedia).not.toHaveBeenCalled();
  await expect(run([source, { ...source, itemId: 'image:43' }, source])).rejects.toThrow(
    '第 2 项导入失败，前 1 项已完成。原件不可用',
  );
  expect(repo.work.assets).toHaveLength(1);
  expect(fetchPluginMedia).toHaveBeenCalledTimes(2);
  await expect(run([source])).resolves.toMatchObject({ items: [{ deduplicated: true }] });
});

it('视频立即回执，同作品串行，查询中断不打断编码，失败与取消不冒充成片', async () => {
  const { editor, queue } = createTempWork();
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const encoder = vi.fn(async (path: string) => {
    await gate;
    if (path.endsWith('bad.mp4')) throw new Error('编码失败');
    writeFileSync(path, 'complete');
    return path;
  });
  const call = async (input: object, request = new AbortController().signal) => {
    const result = VideoToolSchemas.export_work.output.parse(
      await videoTool({
        editor,
        queue,
        frames: dummyInspector,
        name: 'export_work',
        input,
        request,
        services: {
          exportWork: async (_work, _directory, _preset, options) => {
            options.progress?.(0.4);
            return encoder(options.outputPath ?? '');
          },
        },
      }),
    );
    if (!('status' in result)) throw new Error('缺少导出状态');
    return result;
  };
  try {
    const first = await call({ outputPath: 'good.mp4' });
    expect(first.status).toBe('running');
    const next = await call({ kind: 'video', outputPath: 'bad.mp4' });
    expect(next.status).toBe('queued');
    const cancelled = await call({ kind: 'video' });
    queue.cancel(cancelled.jobId);
    expect(await call({ kind: 'status', jobId: cancelled.jobId })).toMatchObject({
      status: 'cancelled',
    });
    await vi.waitFor(() => expect(encoder).toHaveBeenCalledTimes(1));
    const query = { kind: 'status', jobId: first.jobId };
    expect(await call({ ...query, waitSec: 0 })).toMatchObject({
      status: 'running',
      progress: 0.4,
    });
    const poll = new AbortController();
    const interrupted = call(query, poll.signal);
    poll.abort();
    await expect(interrupted).rejects.toThrow();
    const done = call(query);
    release();
    expect(await done).toMatchObject({
      status: 'completed',
      outputPath: 'exports/good.mp4',
      preflight: { ok: true },
    });
    expect(await call({ kind: 'status', jobId: next.jobId })).toMatchObject({
      status: 'failed',
      message: '编码失败',
    });
    expect(encoder).toHaveBeenCalledTimes(2);
    expect(await call(query)).toEqual(await done);
  } finally {
    release();
    queue.close();
  }
});

it('长导出每次最多等 30 秒，超过五分钟仍能查询，作品关闭撤销队列', async () => {
  const { editor, queue } = createTempWork();
  let reportStart: (progress: (value: number) => void) => void = () => {};
  const started = new Promise<(value: number) => void>((resolve) => {
    reportStart = resolve;
  });
  const call = async (input: object) =>
    VideoToolSchemas.export_work.output.parse(
      await videoTool({
        editor,
        queue,
        frames: dummyInspector,
        name: 'export_work',
        input,
        request: new AbortController().signal,
        services: {
          exportWork: async (_work, _directory, _preset, { progress, signal }) => {
            if (!progress) throw new Error('缺少进度');
            reportStart(progress);
            return new Promise<never>((_, reject) =>
              signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
            );
          },
        },
      }),
    );
  vi.useFakeTimers();
  try {
    const job = await call({ kind: 'video' });
    if (!('jobId' in job)) throw new Error('缺少导出编号');
    const progress = await started;
    const query = { kind: 'status', jobId: job.jobId };
    for (let step = 1; step <= 11; step++) {
      const pending = call(query);
      progress(step / 12);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await pending).toMatchObject({
        status: 'running',
        progress: step / 12,
        estimatedRemainingSec: expect.any(Number),
      });
    }
    queue.close();
    expect(await call(query)).toMatchObject({ status: 'cancelled' });
  } finally {
    queue.close();
    vi.useRealTimers();
  }
});
