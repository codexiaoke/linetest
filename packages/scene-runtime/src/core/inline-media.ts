import { TICKS_PER_SECOND, type FrameIndex, type RationalFps } from '@linetest/contracts';

/** 1×1 透明 GIF Data URL，用于离屏几何测量探针及预览异步解码尚未返回时的无损占位。 */
export const TRANSPARENT_MEDIA_PLACEHOLDER =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

type MatteOptions = {
  readonly matte?: 'foreground' | 'mask';
  readonly matteQuality?: 'fast' | 'hair';
};

/** `ctx.asset(assetId, options)` 生成内嵌素材地址的可选播放与抠像参数。 */
export interface InlineAssetUrlOptions extends MatteOptions {
  readonly atSec?: number;
  readonly inSec?: number;
  readonly outSec?: number;
  readonly speed?: number;
  readonly loop?: boolean;
}

/** 单个内嵌 `lt-asset://` 引用的当前帧解析结果，供预览代理池与离屏原片解码器共用。 */
export interface InlineMediaRequest extends MatteOptions {
  readonly token: string;
  readonly assetId: string;
  readonly sourceTick: number;
  readonly sourceFrame: FrameIndex;
}

function isPositiveFinite(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function collectPlaybackParams(options: InlineAssetUrlOptions): string[] {
  const params: string[] = [];
  if (isPositiveFinite(options.inSec)) params.push('in=' + options.inSec);
  if (isPositiveFinite(options.outSec)) params.push('out=' + options.outSec);
  if (isPositiveFinite(options.speed) && options.speed !== 1) params.push('speed=' + options.speed);
  if (options.loop) params.push('loop=1');
  return params;
}

/** 构造可供 HTML `<img>` / `<video>`、SVG `<image>` 与 CSS `url()` 直接使用的作品素材地址。 */
export function buildInlineAssetUrl(assetId: string, options: InlineAssetUrlOptions = {}): string {
  const id = assetId.trim();
  const hasAt = typeof options.atSec === 'number' && Number.isFinite(options.atSec);
  const params = hasAt ? ['at=' + Math.max(0, options.atSec ?? 0)] : collectPlaybackParams(options);
  if (options.matte) {
    params.push('matte=' + options.matte);
    if (options.matteQuality) params.push('quality=' + options.matteQuality);
  }
  return 'lt-asset://' + id + (params.length ? '?' + params.join('&') : '');
}

const INLINE_ASSET_RE =
  /(?:lt-)?asset:\/\/([A-Za-z0-9._-]+)(?:\?((?:&amp;|&(?=[a-z][a-z0-9_-]*=)|[^"')\s<>&#])*))?/gi;

/** 原图、前景、遮罩按质量分槽，不能让未就绪的前景遮住中间层。 */
export function inlineMediaImageKey(
  req: Pick<InlineMediaRequest, 'assetId' | 'matte' | 'matteQuality'>,
): string {
  if (!req.matte) return req.assetId;
  const key = req.assetId + '#matte:' + req.matte;
  return req.matteQuality ? key + ':' + req.matteQuality : key;
}

interface ParsedInlineQuery {
  readonly portrait?: MatteOptions;
  readonly atSec?: number;
  readonly inSec: number;
  readonly outSec?: number;
  readonly speed: number;
  readonly loop: boolean;
}

function parseFiniteNonNegative(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? num : undefined;
}

function parseQueryMap(rawQuery: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of rawQuery.replaceAll('&amp;', '&').split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const key = (eq >= 0 ? part.slice(0, eq) : part).trim().toLowerCase();
    const val = (eq >= 0 ? part.slice(eq + 1) : '1').trim();
    if (key) map.set(key, val);
  }
  return map;
}

function isTruthyQueryFlag(raw: string | undefined): boolean {
  const lower = raw?.toLowerCase();
  return lower === '1' || lower === 'true' || lower === 'yes';
}

function parsePortrait(map: Map<string, string>): MatteOptions {
  const matte = map.get('matte');
  if (matte !== 'foreground' && matte !== 'mask') return {};
  const matteQuality = map.get('quality');
  return matteQuality === 'fast' || matteQuality === 'hair' ? { matte, matteQuality } : { matte };
}

function parseInlineQuery(rawQuery: string | undefined): ParsedInlineQuery {
  if (!rawQuery) return { inSec: 0, speed: 1, loop: false };
  const map = parseQueryMap(rawQuery);
  const atSec = parseFiniteNonNegative(map.get('at') ?? map.get('t'));
  const inSec = parseFiniteNonNegative(map.get('in') ?? map.get('start')) ?? 0;
  const outSec = parseFiniteNonNegative(map.get('out') ?? map.get('end'));
  const rawSpeed = parseFiniteNonNegative(map.get('speed'));
  const speed = rawSpeed && rawSpeed > 0 ? rawSpeed : 1;
  return {
    ...(atSec !== undefined ? { atSec } : {}),
    inSec,
    ...(outSec !== undefined ? { outSec } : {}),
    speed,
    loop: isTruthyQueryFlag(map.get('loop')),
    portrait: parsePortrait(map),
  };
}

function resolveWindowEndTicks(
  inTicks: number,
  outSec: number | undefined,
  durationTicks: number | undefined,
): number | undefined {
  const validDuration = durationTicks && durationTicks > inTicks ? durationTicks : undefined;
  const outCandidate = outSec !== undefined ? Math.round(outSec * TICKS_PER_SECOND) : undefined;
  if (outCandidate === undefined || outCandidate <= inTicks) return validDuration;
  return validDuration !== undefined ? Math.min(outCandidate, validDuration) : outCandidate;
}

function resolveInlineSourceTick(
  query: ParsedInlineQuery,
  localTick: number,
  durationTicks: number | undefined,
): number {
  if (query.atSec !== undefined) {
    const target = Math.round(query.atSec * TICKS_PER_SECOND);
    return durationTicks && durationTicks > 0 ? Math.min(target, durationTicks - 1) : target;
  }
  const inTicks = Math.round(query.inSec * TICKS_PER_SECOND);
  const elapsed = Math.floor(Math.max(0, localTick) * query.speed);
  const endTicks = resolveWindowEndTicks(inTicks, query.outSec, durationTicks);
  if (endTicks === undefined) return inTicks + elapsed;
  const span = Math.max(1, endTicks - inTicks);
  const offset = query.loop ? elapsed % span : Math.min(elapsed, span - 1);
  return inTicks + offset;
}

function tickToSourceFrame(sourceTick: number, fps: Readonly<RationalFps>): FrameIndex {
  return Number(
    (BigInt(Math.max(0, sourceTick)) * BigInt(fps.numerator)) /
      (BigInt(TICKS_PER_SECOND) * BigInt(fps.denominator)),
  );
}

/** 扫描本帧 HTML/SVG/CSS 标记中的全部 `lt-asset://` 引用，按整数时间基换算源帧号并去重。 */
export function extractInlineMediaRequests(
  markup: string,
  ctx: {
    readonly localTick: number;
    readonly defaultFps: Readonly<RationalFps>;
    readonly mediaSources: Readonly<
      Record<string, { readonly fps?: Readonly<RationalFps>; readonly durationTicks?: number }>
    >;
  },
): InlineMediaRequest[] {
  if (!markup.includes('asset://')) return [];
  const byToken = new Map<string, InlineMediaRequest>();
  for (const match of markup.matchAll(INLINE_ASSET_RE)) {
    const token = match[0];
    const assetId = match[1];
    if (!token || !assetId || byToken.has(token)) continue;
    const query = parseInlineQuery(match[2]);
    const source = Object.hasOwn(ctx.mediaSources, assetId) ? ctx.mediaSources[assetId] : undefined;
    const sourceTick = resolveInlineSourceTick(query, ctx.localTick, source?.durationTicks);
    const sourceFrame = tickToSourceFrame(sourceTick, source?.fps ?? ctx.defaultFps);
    byToken.set(token, { token, assetId, sourceTick, sourceFrame, ...query.portrait });
  }
  return [...byToken.values()];
}

/** 几何探针一律使用相同占位，航点布局里的引用可能已不在当前帧的解码清单中。 */
export function maskProbeMedia(markup: string) {
  return markup.replace(INLINE_ASSET_RE, TRANSPARENT_MEDIA_PLACEHOLDER);
}

const VALID_DATA_IMAGE_RE =
  /^data:image\/[a-z0-9.+-]+(?:;charset=[^;,]+)?;base64,[A-Za-z0-9+/]+=*$/i;

/** 将图层标记中的 `lt-asset://` 引用替换为当前帧已解码位图（图片回退第 0 帧，未就绪使用 1×1 透明占位）。 */
export function resolveInlineMediaMarkup(
  markup: string,
  requests: readonly InlineMediaRequest[] | undefined,
  images: Readonly<Record<string, Readonly<Record<number, string>>>>,
): string {
  if (!requests?.length) return markup;
  const replacements = new Map<string, string>();
  for (const req of requests) {
    const key = inlineMediaImageKey(req);
    const bucket = Object.hasOwn(images, key) ? images[key] : undefined;
    const candidate = bucket?.[req.sourceFrame] ?? bucket?.[0];
    const dataUrl =
      candidate && VALID_DATA_IMAGE_RE.test(candidate) ? candidate : TRANSPARENT_MEDIA_PLACEHOLDER;
    replacements.set(req.token, dataUrl);
  }
  // 一次匹配完整地址，原图 token 可能是带查询前景地址的前缀。
  return markup.replace(INLINE_ASSET_RE, (token) => replacements.get(token) ?? token);
}
