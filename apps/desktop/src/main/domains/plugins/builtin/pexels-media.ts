import { z } from 'zod';
import { FrameImageSchema, type PluginStatusSummary } from '@linetest/contracts';
import type { AgentToolDefinition, MediaSourcePlugin, PluginMedia } from '@linetest/plugin-sdk';
import {
  downloadMedia,
  fetchOnline,
  httpUrl,
  onlineMediaSettings,
  type OnlineMediaSettings,
} from '../http-media.js';
import { PEXELS_MEDIA_PLUGIN_ID, type FetchImpl, type StoredPlugins } from '../plugin-ids.js';
import { buildStockContactSheet, stockSearchInput } from './stock-contact-sheet.js';

export const PEXELS_BASE_URL = 'https://api.pexels.com';

const pexelsSearchInput = stockSearchInput.extend({
  kind: z.enum(['all', 'image', 'video']).default('all'),
  // 旧调用方仍可一次取 50 条，拼图始终只覆盖前 9 条。
  limit: z.int().min(1).max(50).default(9),
});
const dimensions = {
  width: z.int().positive().optional(),
  height: z.int().positive().optional(),
};
const stockSearchOutput = z.strictObject({
  items: z.array(
    z.strictObject({
      id: z.string(),
      title: z.string(),
      kind: z.enum(['image', 'video']),
      previewUrl: httpUrl,
      ...dimensions,
      durationSec: z.number().nonnegative().optional(),
      author: z.string().optional(),
      license: z.literal('Pexels License'),
    }),
  ),
  contactSheet: FrameImageSchema.optional(),
});
const pexelsPhoto = z.object({
  id: z.int().positive(),
  ...dimensions,
  photographer: z.string().nullish(),
  alt: z.string().nullish(),
  src: z.object({
    original: httpUrl,
    medium: httpUrl.optional(),
  }),
});
const pexelsVideo = z.object({
  id: z.int().positive(),
  ...dimensions,
  duration: z.number().nonnegative().nullish(),
  user: z.object({ name: z.string().nullish() }).nullish(),
  image: httpUrl,
});
const pexelsVideoDetails = z.object({
  video_files: z.array(
    z.object({
      file_type: z.string().nullish(),
      link: httpUrl,
      width: z.number().nullish(),
      height: z.number().nullish(),
    }),
  ),
});

async function requestPexels(
  settings: OnlineMediaSettings,
  fetchImpl: FetchImpl,
  path: string,
  signal: AbortSignal,
): Promise<unknown> {
  const { apiKey, baseUrl } = settings.requireAccess();
  const apiBase = baseUrl.endsWith('/v1') ? baseUrl : baseUrl + '/v1';
  const response = await fetchOnline(fetchImpl, {
    url: apiBase + path,
    signal,
    label: 'Pexels 请求',
    init: { headers: { authorization: apiKey }, redirect: 'error' },
  });
  const value: unknown = await response.json();
  signal.throwIfAborted();
  return value;
}

function interleaveResults<A, B>(first: readonly A[], second: readonly B[]): Array<A | B> {
  const items: Array<A | B> = [];
  for (let i = 0; i < Math.max(first.length, second.length); i++) {
    const a = first[i];
    const b = second[i];
    if (a) items.push(a);
    if (b) items.push(b);
  }
  return items;
}

async function searchPexels(
  settings: OnlineMediaSettings,
  fetchImpl: FetchImpl,
  redactTitle: (text: string) => string,
  input: z.output<typeof pexelsSearchInput> & { signal: AbortSignal },
) {
  const { query, signal, kind, orientation, limit } = input;
  signal.throwIfAborted();
  settings.requireAccess();
  const qs = new URLSearchParams({ query, per_page: String(limit) });
  if (orientation) qs.set('orientation', orientation);
  const [photos, videos] = await Promise.all([
    kind === 'video'
      ? []
      : requestPexels(settings, fetchImpl, '/search?' + qs, signal).then(
          (data) => z.object({ photos: z.array(pexelsPhoto) }).parse(data).photos,
        ),
    kind === 'image'
      ? []
      : requestPexels(settings, fetchImpl, '/videos/search?' + qs, signal).then(
          (data) => z.object({ videos: z.array(pexelsVideo) }).parse(data).videos,
        ),
  ]);
  signal.throwIfAborted();
  const images = photos.map(({ id, alt, src, width, height, photographer }) => ({
    id: 'image:' + id,
    title: redactTitle(alt?.trim() || 'Pexels 图片 #' + id),
    kind: 'image' as const,
    previewUrl: src.medium ?? src.original,
    width,
    height,
    author: photographer?.trim() ? redactTitle(photographer.trim()) : undefined,
    license: 'Pexels License' as const,
  }));
  const clips = videos.map(({ id, image, width, height, duration, user }) => ({
    id: 'video:' + id,
    title: 'Pexels 视频 #' + id,
    kind: 'video' as const,
    previewUrl: image,
    width,
    height,
    durationSec: duration ?? undefined,
    author: user?.name?.trim() ? redactTitle(user.name.trim()) : undefined,
    license: 'Pexels License' as const,
  }));
  // 交错保留两类的相关性排序，限制总条数时也能看到两类结果。
  return interleaveResults(images, clips);
}

async function fetchPexelsItem(
  settings: OnlineMediaSettings,
  fetchImpl: FetchImpl,
  id: string,
  signal: AbortSignal,
): Promise<PluginMedia> {
  signal.throwIfAborted();
  settings.requireAccess();
  const match = /^(image|video):([1-9][0-9]*)$/.exec(id);
  if (!match) throw new Error('无效的 Pexels 素材标识');
  const [, kind, number] = match;
  if (kind === 'image') {
    const photo = pexelsPhoto.parse(
      await requestPexels(settings, fetchImpl, '/photos/' + number, signal),
    );
    return downloadMedia(fetchImpl, {
      rawUrl: photo.src.original,
      signal,
      kind: 'image',
      name: 'pexels-photo-' + number,
      fallback: '.jpg',
    });
  }
  const video = pexelsVideoDetails.parse(
    await requestPexels(settings, fetchImpl, '/videos/videos/' + number, signal),
  );
  const original = video.video_files
    .filter((file) => file.file_type === 'video/mp4')
    .sort((a, b) => (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0))[0];
  if (!original) throw new Error('Pexels 未返回可下载的 MP4 原件');
  return downloadMedia(fetchImpl, {
    rawUrl: original.link,
    signal,
    kind: 'video',
    name: 'pexels-video-' + number,
    fallback: '.mp4',
  });
}

/** 图片与视频标识分开命名，下载可在重启后重新查询原件，无需保留检索缓存。 */
export function createPexelsPlugin(
  settings: OnlineMediaSettings,
  fetchImpl: FetchImpl,
  redactTitle: (text: string) => string,
): MediaSourcePlugin {
  const search = (input: z.output<typeof pexelsSearchInput>, signal: AbortSignal) =>
    searchPexels(settings, fetchImpl, redactTitle, { ...input, signal });

  return {
    id: PEXELS_MEDIA_PLUGIN_ID,
    kind: 'media_source',
    tools: [
      {
        name: 'search_stock_media',
        description:
          '按类型、画幅检索 Pexels 图片与视频。拼图编号对应前 9 项，选好后用 inspect_media 从 pexels_stock_media 导入。',
        inputSchema: pexelsSearchInput,
        outputSchema: stockSearchOutput,
        async execute(input, signal) {
          const options = pexelsSearchInput.parse(input);
          const items = (await search(options, signal)).slice(0, options.limit);
          const contactSheet = options.includeContactSheet
            ? await buildStockContactSheet(items, fetchImpl, signal)
            : undefined;
          return { items, ...(contactSheet && { contactSheet }) };
        },
      },
    ],
    async search(query, signal) {
      // SDK 检索仍各取 25 条，仅返回原有的预览字段，不下载拼图。
      const items = await search(pexelsSearchInput.parse({ query, limit: 25 }), signal);
      return items.map(({ id, title, kind, previewUrl }) => ({ id, title, kind, previewUrl }));
    },
    fetch: (id, signal) => fetchPexelsItem(settings, fetchImpl, id, signal),
  };
}

/** 构造 Pexels 素材检索插件的状态摘要。 */
export function summarizePexelsMedia(
  cfg: StoredPlugins[string] | undefined,
  tools: readonly AgentToolDefinition[],
): PluginStatusSummary {
  const pexels = onlineMediaSettings(cfg?.settings, PEXELS_BASE_URL);
  return {
    id: PEXELS_MEDIA_PLUGIN_ID,
    name: 'Pexels 素材检索',
    kind: 'media_source',
    description: '检索 Pexels 图片与视频，挑选后可下载原件。',
    enabled: Boolean(cfg?.enabled),
    configured: pexels.configured,
    publicSettings: pexels.baseUrl ? { baseUrl: pexels.baseUrl } : {},
    hasSecret: Boolean(pexels.apiKey),
    tools: tools.filter((t) => t.pluginId === PEXELS_MEDIA_PLUGIN_ID).map((t) => t.name),
  };
}
