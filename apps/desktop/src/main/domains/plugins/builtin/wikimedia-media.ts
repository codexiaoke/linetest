import { z } from 'zod';
import { FrameImageSchema, type PluginStatusSummary } from '@linetest/contracts';
import type { AgentToolDefinition, MediaSourcePlugin } from '@linetest/plugin-sdk';
import { downloadMedia, fetchOnline, httpUrl } from '../http-media.js';
import { WIKIMEDIA_MEDIA_PLUGIN_ID, type FetchImpl } from '../plugin-ids.js';
import { builtinPluginManifest } from './manifests.js';
import { buildStockContactSheet, stockSearchInput } from './stock-contact-sheet.js';

const endpoint = 'https://commons.wikimedia.org/w/api.php';
const userAgent = 'Linetest/0.5 (https://github.com/codexiaoke/linetest; desktop video editor)';
const pageIdPattern = /^page:([1-9][0-9]*)$/;
const dimension = z.int().positive();
const metadata = z.object({ value: z.string() }).optional();
const imageInfo = z.object({
  url: httpUrl,
  thumburl: httpUrl.nullish(),
  descriptionurl: httpUrl.optional(),
  width: dimension,
  height: dimension,
  mime: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  extmetadata: z
    .object({
      Artist: metadata,
      LicenseShortName: metadata,
      ImageDescription: metadata,
    })
    .optional(),
});
const filePage = z.object({
  pageid: z.int().positive(),
  index: z.int().optional(),
  title: z.string().optional(),
  ns: z.literal(6).optional(),
  imageinfo: z.array(z.unknown()),
});
const apiResponse = z.object({
  error: z.unknown().optional(),
  query: z.object({ pages: z.record(z.string(), z.unknown()).optional() }).optional(),
});
const searchOutput = z.strictObject({
  items: z.array(
    z.strictObject({
      id: z.string().regex(pageIdPattern),
      kind: z.literal('image'),
      title: z.string(),
      width: dimension,
      height: dimension,
      previewUrl: httpUrl,
      pageUrl: httpUrl,
      author: z.string().optional(),
      license: z.string().optional(),
      description: z.string().optional(),
    }),
  ),
  contactSheet: FrameImageSchema.optional(),
});

type Options = z.output<typeof stockSearchInput>;

function plainText(value: string | undefined, limit: number) {
  return (
    value
      ?.replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&quot;/gi, '"')
      .replace(/&#0*39;|&apos;/gi, "'")
      .replace(/&amp;/gi, '&')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, limit) || undefined
  );
}

function orientationOf({ width, height }: z.output<typeof imageInfo>) {
  if (width > height * 1.05) return 'landscape';
  if (height > width * 1.05) return 'portrait';
  return 'square';
}

/** 查询和入库共用位图校验。API 默认用页号作对象键，需按搜索 index 恢复相关性顺序。 */
async function queryFiles(
  fetchImpl: FetchImpl,
  params: Record<string, string>,
  signal: AbortSignal,
) {
  const qs = new URLSearchParams({
    action: 'query',
    format: 'json',
    origin: '*',
    prop: 'imageinfo',
    iiprop: 'url|size|mime|extmetadata',
    ...params,
  });
  const response = await fetchOnline(fetchImpl, {
    url: endpoint + '?' + qs,
    label: 'Wikimedia 请求',
    signal,
  });
  const data = apiResponse.parse(await response.json());
  signal.throwIfAborted();
  if (data.error) throw new Error('Wikimedia 查询失败，请稍后重试');
  return Object.values(data.query?.pages ?? {})
    .flatMap((raw) => {
      const page = filePage.safeParse(raw).data;
      const info = imageInfo.safeParse(page?.imageinfo[0]).data;
      return page && info ? [{ page, info }] : [];
    })
    .sort((a, b) => (a.page.index ?? 0) - (b.page.index ?? 0));
}

async function searchFiles(fetchImpl: FetchImpl, options: Options, signal: AbortSignal) {
  const { query, limit, orientation } = options;
  const pages = await queryFiles(
    fetchImpl,
    {
      generator: 'search',
      gsrnamespace: '6',
      gsrsearch: query,
      gsrlimit: String(limit),
      iiurlwidth: '640',
    },
    signal,
  );
  return pages
    .filter(({ info }) => !orientation || orientationOf(info) === orientation)
    .slice(0, limit)
    .map(({ page, info }) => ({
      id: 'page:' + page.pageid,
      title: page.title?.replace(/^File:/i, '') || 'Wikimedia Commons #' + page.pageid,
      kind: 'image' as const,
      width: info.width,
      height: info.height,
      previewUrl: info.thumburl ?? info.url,
      pageUrl: info.descriptionurl ?? 'https://commons.wikimedia.org/?curid=' + page.pageid,
      author: plainText(info.extmetadata?.Artist?.value, 240),
      license: plainText(info.extmetadata?.LicenseShortName?.value, 100),
      description: plainText(info.extmetadata?.ImageDescription?.value, 320),
    }));
}

async function fetchFile(fetchImpl: FetchImpl, id: string, signal: AbortSignal) {
  const pageid = pageIdPattern.exec(id)?.[1];
  if (!pageid || !Number.isSafeInteger(Number(pageid)))
    throw new Error('无效的 Wikimedia 素材标识');
  const files = await queryFiles(fetchImpl, { pageids: pageid, iiurlwidth: '2048' }, signal);
  const info = files.find(({ page }) => String(page.pageid) === pageid)?.info;
  if (!info) throw new Error('Wikimedia 未返回对应的可下载位图');
  // 大图优先使用 Commons 缩放版；即使服务器忽略了宽度限制，也不允许无界缓冲原件。
  return downloadMedia(fetchImpl, {
    rawUrl: info.width > 2048 && info.thumburl ? info.thumburl : info.url,
    signal,
    kind: 'image',
    name: 'wikimedia-' + pageid,
    fallback: info.mime === 'image/jpeg' ? '.jpg' : '.' + info.mime.slice(6),
    maxBytes: 32 * 1024 * 1024,
  });
}

/** Commons 无需凭据。查询、预览和原件请求均标明应用及联系地址。 */
export function createWikimediaPlugin(fetchImpl: FetchImpl): MediaSourcePlugin {
  const request: FetchImpl = (url, init) =>
    fetchImpl(url, { ...init, headers: { 'User-Agent': userAgent }, redirect: 'error' });
  return {
    id: WIKIMEDIA_MEDIA_PLUGIN_ID,
    kind: 'media_source',
    tools: [
      {
        name: 'search_wikimedia_media',
        description:
          '免密钥检索 Wikimedia Commons 历史、人物、地图和科普图片。按拼图编号选片，用 inspect_media 从 wikimedia_commons_media 导入，核对原页并保留作者及许可出处。',
        inputSchema: stockSearchInput,
        outputSchema: searchOutput,
        async execute(input, signal) {
          const options = stockSearchInput.parse(input);
          const items = await searchFiles(request, options, signal);
          const contactSheet = options.includeContactSheet
            ? await buildStockContactSheet(items, request, signal)
            : undefined;
          return { items, ...(contactSheet && { contactSheet }) };
        },
      },
    ],
    search: (query, signal) => searchFiles(request, stockSearchInput.parse({ query }), signal),
    fetch: (id, signal) => fetchFile(request, id, signal),
  };
}

/** 关闭只撤下工具，重新启用时无需补填密钥。 */
export function summarizeWikimediaMedia(
  enabled: boolean,
  tools: readonly AgentToolDefinition[],
): PluginStatusSummary {
  const { id, name, description } = builtinPluginManifest(WIKIMEDIA_MEDIA_PLUGIN_ID);
  return {
    id,
    name,
    description,
    kind: 'media_source',
    enabled,
    configured: true,
    publicSettings: {},
    hasSecret: false,
    tools: tools.filter((tool) => tool.pluginId === id).map((tool) => tool.name),
  };
}
