import { HtmlLayoutSchema, type HtmlLayout } from '@linetest/contracts';
import type { FrameViewport, HtmlLayoutProbe } from '@linetest/scene-runtime';
import { awaitWithAbort } from '../../infra/abort.js';
import { sha256 } from '../../infra/media/scene-files.js';

/** 离屏 HTML 几何测量的缓存查询键与取消信号。 */
export interface HtmlLayoutCacheRequest {
  /** 同一作品内共享测量，未传时沿用原来的公共缓存。 */
  readonly scope?: string;
  readonly source: string;
  readonly viewport: FrameViewport;
  readonly probe: HtmlLayoutProbe;
  readonly signal: AbortSignal;
}

// 同一作品的工作台、试跑、抽帧和两条导出链路共享几何。只存摘要和盒子，避免留存大图。
const layouts = new Map<string, Promise<HtmlLayout>>();
const MAX_LAYOUTS = 256;
const OWNER_CANCELLED = Symbol('取消测量');

/** 作品关闭时同时丢弃在途条目；迟到的完成回调不会重新填充缓存。 */
export function clearHtmlLayouts() {
  layouts.clear();
}

/** 作用域编码后带结束分隔符，避免作品目录与其子目录互相匹配。 */
export function clearHtmlLayoutsForScope(scope: string): void {
  const prefix = JSON.stringify(scope) + '/';
  for (const key of layouts.keys()) {
    if (key.startsWith(prefix)) layouts.delete(key);
  }
}

function layoutCacheKey({ scope, source, viewport, probe }: HtmlLayoutCacheRequest): string {
  const { aspectRatio, widthPx, heightPx } = viewport;
  return (
    JSON.stringify(scope ?? null) +
    '/' +
    sha256(source) +
    '/' +
    aspectRatio +
    '/' +
    widthPx +
    'x' +
    heightPx +
    '/' +
    sha256(probe.svg + JSON.stringify(probe.scrolls))
  );
}

function evictOldestLayout(): void {
  if (layouts.size <= MAX_LAYOUTS) return;
  const first = layouts.keys().next();
  if (!first.done) layouts.delete(first.value);
}

function getOrStartLayoutTask(
  key: string,
  signal: AbortSignal,
  measure: () => Promise<unknown>,
): Promise<HtmlLayout> {
  const existing = layouts.get(key);
  if (existing) {
    // Map 覆盖已有键不改变顺序，命中时显式移到末尾，在途任务也只保留一份。
    layouts.delete(key);
    layouts.set(key, existing);
    return existing;
  }
  const task = awaitWithAbort(measure(), signal)
    .then((value) => HtmlLayoutSchema.parse(value))
    .catch((error) => {
      if (layouts.get(key) === task) layouts.delete(key);
      throw signal.aborted ? OWNER_CANCELLED : error;
    });
  layouts.set(key, task);
  evictOldestLayout();
  return task;
}

/** 两次测量串行共用离屏页。航点和当前帧分开缓存，页面推走时只需复用到达时的节点。 */
export async function cachedHtmlLayout(
  request: HtmlLayoutCacheRequest,
  measure: (probe: HtmlLayoutProbe) => Promise<unknown>,
  audit = false,
): Promise<HtmlLayout | null> {
  const { arrival, ...current } = request.probe;
  const read = (probe: HtmlLayoutProbe) =>
    cachedSingleLayout({ ...request, probe }, () => measure(probe));
  if (!arrival) return read(current);
  const anchor = await read({ ...arrival, required: true });
  if (!anchor) return null;
  const layout = audit || current.required ? await read(current) : { nodes: [], overflow: [] };
  return layout && { ...layout, arrivalNodes: anchor.nodes };
}

/** 跳过光标与变焦的不相关变动；动态换字、滚动容器、画幅和源码变更均重新测量。 */
async function cachedSingleLayout(
  request: HtmlLayoutCacheRequest,
  measure: () => Promise<unknown>,
): Promise<HtmlLayout | null> {
  const { signal } = request;
  signal.throwIfAborted();
  const key = layoutCacheKey(request);
  // 抽帧、导出各自持有离屏页，取消会销毁该页。仍有效的等待者改用自己的页面重新竞争一次测量。
  for (;;) {
    signal.throwIfAborted();
    const task = getOrStartLayoutTask(key, signal, measure);
    try {
      return await awaitWithAbort(task, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (error !== OWNER_CANCELLED) return null;
    }
  }
}
