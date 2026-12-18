import { z } from 'zod';
import { awaitWithAbort } from '../../../infra/abort.js';
import {
  buildContactSheetHtml,
  encodeInspectionImage,
  withRasterizer,
} from '../../export/index.js';
import { httpUrl, readBoundedMedia } from '../http-media.js';
import type { FetchImpl } from '../plugin-ids.js';

/** 两个图库默认只取一板，关闭预览时不访问缩略图 CDN。 */
export const stockSearchInput = z.strictObject({
  query: z.string().trim().min(1),
  orientation: z.enum(['landscape', 'portrait', 'square']).optional(),
  limit: z.int().min(1).max(20).default(9),
  includeContactSheet: z.boolean().default(true),
});

interface Candidate {
  id: string;
  title: string;
  previewUrl: string;
  kind?: 'image' | 'video';
  width?: number | undefined;
  height?: number | undefined;
  durationSec?: number | undefined;
}

const viewport = { aspectRatio: '16:9' as const, widthPx: 1280, heightPx: 720 };
const maxBytes = 2 * 1024 * 1024;

function labelFor({ id, durationSec, width, height }: Candidate, number: number) {
  const label = '#' + number + ' ' + id;
  if (durationSec !== undefined) return label + ' · ' + durationSec + 's';
  return width && height ? label + ' · ' + width + '×' + height : label;
}

async function previewDataUrl(url: string, fetchImpl: FetchImpl, request: AbortSignal) {
  const signal = AbortSignal.any([request, AbortSignal.timeout(5000)]);
  signal.throwIfAborted();
  // 与检索接口完全分开构造请求，禁止转发 API 密钥、携带 URL 凭据或跟随重定向。
  const response = await awaitWithAbort(
    fetchImpl(httpUrl.parse(url), { signal, redirect: 'error' }),
    signal,
  );
  const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (!response.ok || !mime || !['image/jpeg', 'image/png', 'image/webp'].includes(mime)) {
    void response.body?.cancel().catch(() => {});
    return;
  }
  const bytes = await readBoundedMedia(response, maxBytes, signal);
  if (bytes.length) return 'data:' + mime + ';base64,' + bytes.toString('base64');
}

/** 同时最多下载四张，沿用候选原序号，局部失败或乱序返回都不能让导演认错素材。 */
export async function buildStockContactSheet(
  items: readonly Candidate[],
  fetchImpl: FetchImpl,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const queue = items.slice(0, 9).entries();
  const tiles: { frameIndex: number; dataUrl: string; label: string }[] = [];
  async function download() {
    for (const [index, item] of queue) {
      try {
        const dataUrl = await previewDataUrl(item.previewUrl, fetchImpl, signal);
        if (dataUrl) tiles.push({ frameIndex: index, dataUrl, label: labelFor(item, index + 1) });
      } catch {
        // 单图超时或坏链只跳过该图，用户取消则终止整个检索。
        signal.throwIfAborted();
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, download));
  signal.throwIfAborted();
  if (!tiles.length) return;
  try {
    tiles.sort((a, b) => a.frameIndex - b.frameIndex);
    const png = await withRasterizer(viewport, signal, async ({ capture, callPage }) => {
      try {
        return await capture(buildContactSheetHtml(tiles, viewport));
      } catch (error) {
        signal.throwIfAborted();
        if (!callPage || tiles.length === 1) throw error;
        // 离屏页会整体预解码。仅在失败时逐张排查伪装成位图的损坏响应，再重绘一次。
        const decoded = await Promise.allSettled(
          tiles.map(({ dataUrl }) =>
            callPage(
              'inspectImage',
              Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'),
            ),
          ),
        );
        signal.throwIfAborted();
        const valid = tiles.filter((_, index) => decoded[index]?.status === 'fulfilled');
        if (!valid.length || valid.length === tiles.length) throw error;
        return capture(buildContactSheetHtml(valid, viewport));
      }
    });
    const sheet = await encodeInspectionImage(png, 1280);
    signal.throwIfAborted();
    if (sheet.mimeType === 'image/jpeg') return sheet;
  } catch {
    // 非 Electron 环境或离屏窗口不可用时仍保留检索到的候选与出处。
    signal.throwIfAborted();
  }
}
