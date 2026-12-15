import { ingestAsset } from '../../domains/media/ingest/asset-ingest.js';
import { writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssetInventory, MediaBranches, TICKS_PER_SECOND } from '@linetest/contracts';
import { JobQueue } from '../../infra/job-queue.js';
import { buildContactSheetHtml } from '../../domains/export/offscreen-renderer.js';
import { coreDomain } from '../../infra/ports.js';
import { SessionLog } from '../../domains/work/storage/session-log.js';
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

  it('get_work_outline(includeAssets) 返回素材源与生图插件公开摘要且不含任何密钥字段', async () => {
    const { editor, queue } = createTempWork();
    const result = (await videoTool({
      editor,
      queue,
      frames: dummyInspector,
      name: 'get_work_outline',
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
    })) as { inventory: ReturnType<typeof AssetInventory.output.parse> };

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

  it('add_media(plugin) 支持纯入库去重、可选入轨修改卡以及定稿锁拦截', async () => {
    const { dir, editor, queue } = createTempWork();
    const fetchPluginMedia = vi.fn(async () => ({
      kind: 'image' as const,
      filename: 'pexels-photo-42.png',
      bytes: new Uint8Array(TINY_PNG),
    }));

    // 1. 首次纯入库（不自动入轨）
    const first = (await videoTool({
      editor,
      queue,
      frames: dummyInspector,
      name: 'add_media',
      input: { source: 'plugin', pluginId: 'pexels_stock_media', itemId: 'image:42' },
      request: new AbortController().signal,
      services: { fetchPluginMedia },
    })) as ReturnType<typeof MediaBranches.plugin.output.parse>;

    expect(first.kind).toBe('image');
    expect(first.deduplicated).toBe(false);
    expect(first.card).toBeUndefined();
    expect(first.path.startsWith('assets/generated/')).toBe(true);
    expect(first).not.toHaveProperty('external');
    expect(existsSync(join(dir, first.path))).toBe(true);

    // 2. 同内容再次引入自动按 SHA-256 去重，同时指定入轨生成修改卡
    const overlayTrackId = editor.repo.work.tracks.find((t) => t.kind === 'overlay')?.id;
    const second = (await videoTool({
      editor,
      queue,
      frames: dummyInspector,
      name: 'add_media',
      input: {
        source: 'plugin',
        pluginId: 'pexels_stock_media',
        itemId: 'image:42',
        trackId: overlayTrackId,
        startTick: TICKS_PER_SECOND,
        durationTicks: 3 * TICKS_PER_SECOND,
        clipTitle: '机房实拍',
        summary: '将机房照片加入叠加轨',
      },
      request: new AbortController().signal,
      services: { fetchPluginMedia },
    })) as ReturnType<typeof MediaBranches.plugin.output.parse>;

    expect(second.deduplicated).toBe(true);
    expect(second.assetId).toBe(first.assetId);
    expect(second.card?.status).toBe('pending');
    expect(editor.repo.work.assets).toHaveLength(1);

    // 接受修改卡后锁定该片段，验证替换定稿片段在调用外部拉取前被拦截。
    if (second.card) editor.review(second.card.cardId, 'accept');
    const addedClip = editor.repo.work.tracks
      .flatMap((t) => t.clips)
      .find((c) => c.title === '机房实拍');
    expect(addedClip).toBeDefined();
    if (!addedClip) return;
    editor.command([{ type: 'lock_clip', clipId: addedClip.id }]);
    fetchPluginMedia.mockClear();

    await expect(
      videoTool({
        editor,
        queue,
        frames: dummyInspector,
        name: 'add_media',
        input: {
          source: 'plugin',
          pluginId: 'pexels_stock_media',
          itemId: 'image:99',
          clipId: addedClip.id,
        },
        request: new AbortController().signal,
        services: { fetchPluginMedia },
      }),
    ).rejects.toThrow('目标片段已定稿');
    expect(fetchPluginMedia).not.toHaveBeenCalled();
  });

  it('add_media(generate) 原子归档生成图片、返回压缩缩略图并可同步生成入轨修改卡', async () => {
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
      name: 'add_media',
      input: {
        source: 'generate',
        prompt: '深空 GPU 芯片电路蓝图',
        clipTitle: 'AI 芯片插画',
        durationTicks: 4 * TICKS_PER_SECOND,
        summary: '生成并插入 AI 芯片插画',
      },
      request: new AbortController().signal,
      services: { generatePluginImage, encodeThumbnail },
    })) as ReturnType<typeof MediaBranches.generate.output.parse>;

    expect(generatePluginImage).toHaveBeenCalledWith(
      undefined,
      '深空 GPU 芯片电路蓝图',
      expect.any(AbortSignal),
    );
    expect(encodeThumbnail).toHaveBeenCalledTimes(1);
    expect(out.deduplicated).toBe(false);
    expect(out.thumbnail).toEqual({ mimeType: 'image/jpeg', data: 'Y29tcGFjdC10aHVtYg==' });
    expect(out.card?.status).toBe('pending');
    expect(existsSync(join(dir, out.path))).toBe(true);

    // 不允许向人声/音频轨生成图片，且在调用外部生图接口前拦截。
    const voiceTrackId = editor.repo.work.tracks.find((t) => t.kind === 'voice')?.id;
    generatePluginImage.mockClear();
    await expect(
      videoTool({
        editor,
        queue,
        frames: dummyInspector,
        name: 'add_media',
        input: { source: 'generate', prompt: '测试', trackId: voiceTrackId },
        request: new AbortController().signal,
        services: { generatePluginImage },
      }),
    ).rejects.toThrow('不能插入音频或人声轨');
    expect(generatePluginImage).not.toHaveBeenCalled();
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
    name: 'get_work_outline',
    input: { includeAssets: true },
    request: signal,
  });
  expect(inventory).toMatchObject({
    inventory: { assets: [{ location: { kind: 'external', ...location } }] },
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
      name: 'add_media',
      input,
      request: signal,
      services: {
        fetchPluginMedia: media,
        generatePluginImage: media,
        encodeThumbnail: async () => ({ mimeType: 'image/png', data: TINY_PNG.toString('base64') }),
      },
    });
    expect(output).toMatchObject({ assetId: asset.id, deduplicated: true, ...location });
    expect(JSON.stringify(output)).not.toContain(root);
  }
  const preflight = () =>
    videoTool({
      editor,
      queue,
      frames: dummyInspector,
      name: 'export',
      input: { kind: 'preflight' },
      request: signal,
    });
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
    videoTool({
      editor,
      queue,
      frames: dummyInspector,
      name: 'export',
      input: { kind: 'video' },
      request: signal,
    }),
  ).rejects.toThrow(/素材文件缺失：原始 图片.png$/);
  expect(JSON.stringify([inventory, await preflight()])).not.toContain(root);
  expect(repo.work.assets[0]?.location).toEqual(asset.location);
});

it('素材生成和入轨分开提交，第二次引入素材可给方案前卡新建的片段加候选', async () => {
  const { editor, queue } = createTempWork();
  const insert = async (options: object) => {
    const { card } = MediaBranches.plugin.output.parse(
      await videoTool({
        editor,
        queue,
        frames: dummyInspector,
        name: 'add_media',
        input: {
          source: 'plugin',
          pluginId: 'source',
          itemId: 'image:1',
          plan: '样片',
          ...options,
        },
        request: new AbortController().signal,
        services: {
          fetchPluginMedia: async () => ({
            kind: 'image',
            filename: 'sample.png',
            bytes: TINY_PNG,
          }),
        },
      }),
    );
    if (!card?.plan) throw Error('没有方案');
    return card;
  };
  const a = await insert({ trackId: 'main', startTick: 0 });
  const command = a.commands[0];
  if (command?.type !== 'add_clip') throw Error('没有入轨命令');
  const b = await insert({ clipId: command.clip.id, takeId: 'next' });
  expect(b.plan?.dependsOn).toEqual([a.cardId]);
  expect(editor.repo.work.tracks[0]?.clips).toEqual([]);
  expect(editor.previewCard(b.cardId).work.tracks[0]?.clips[0]?.activeTakeId).toBe('next');
  queue.close();
});
