import { z } from 'zod';
import type { PluginStatusSummary } from '@linetest/contracts';
import type { AgentToolDefinition, MediaSourcePlugin, PluginMedia } from '@linetest/plugin-sdk';
import {
  downloadMedia,
  fetchOnline,
  httpUrl,
  onlineMediaSettings,
  type OnlineMediaSettings,
} from '../http-media.js';
import { PEXELS_MEDIA_PLUGIN_ID, type FetchImpl, type StoredPlugins } from '../plugin-ids.js';

export const PEXELS_BASE_URL = 'https://api.pexels.com';

const stockSearchInput = z.strictObject({
  query: z.string().trim().min(1),
  limit: z.int().min(1).max(50).default(20),
});
const stockSearchOutput = z.strictObject({
  items: z.array(
    z.strictObject({
      id: z.string(),
      title: z.string(),
      kind: z.enum(['image', 'video']),
      previewUrl: httpUrl,
    }),
  ),
});
const pexelsPhoto = z.object({
  id: z.int().positive(),
  alt: z.string().nullish(),
  src: z.object({
    original: httpUrl,
    medium: httpUrl.optional(),
  }),
});
const pexelsVideo = z.object({
  id: z.int().positive(),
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
  input: { query: string; signal: AbortSignal },
) {
  const { query, signal } = input;
  signal.throwIfAborted();
  settings.requireAccess();
  const parsed = stockSearchInput.parse({ query });
  const qs = new URLSearchParams({ query: parsed.query, per_page: '25' });
  const [photos, videos] = await Promise.all([
    requestPexels(settings, fetchImpl, '/search?' + qs, signal).then((data) =>
      z.object({ photos: z.array(pexelsPhoto) }).parse(data),
    ),
    requestPexels(settings, fetchImpl, '/videos/search?' + qs, signal).then((data) =>
      z.object({ videos: z.array(pexelsVideo) }).parse(data),
    ),
  ]);
  signal.throwIfAborted();
  const images = photos.photos.map(({ id, alt, src }) => ({
    id: 'image:' + id,
    title: redactTitle(alt?.trim() || 'Pexels 图片 #' + id),
    kind: 'image' as const,
    previewUrl: src.medium ?? src.original,
  }));
  const clips = videos.videos.map(({ id, image }) => ({
    id: 'video:' + id,
    title: 'Pexels 视频 #' + id,
    kind: 'video' as const,
    previewUrl: image,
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
  const search = (query: string, signal: AbortSignal) =>
    searchPexels(settings, fetchImpl, redactTitle, { query, signal });

  return {
    id: PEXELS_MEDIA_PLUGIN_ID,
    kind: 'media_source',
    tools: [
      {
        name: 'search_stock_media',
        description: '在 Pexels 检索图片和视频，返回素材标识和预览地址。',
        inputSchema: stockSearchInput,
        outputSchema: stockSearchOutput,
        async execute(input, signal) {
          const { query, limit } = stockSearchInput.parse(input);
          return { items: (await search(query, signal)).slice(0, limit) };
        },
      },
    ],
    search,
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
