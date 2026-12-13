import { HtmlLayoutSchema, type HtmlLayout } from '@linetest/contracts';
import type { FrameViewport, HtmlLayoutProbe } from '@linetest/scene-runtime';
import { awaitWithAbort } from './work-media-session.js';
import { sha256 } from './scene-files.js';

// 同一作品的工作台、试跑、抽帧和两条导出链路共享几何。只存摘要和盒子，避免留存大图。
const layouts = new Map<string, Promise<HtmlLayout>>();
const MAX_LAYOUTS = 256;

/** 作品关闭时同时丢弃在途条目；迟到的完成回调不会重新填充缓存。 */
export function clearHtmlLayouts() {
  layouts.clear();
}

/** 跳过光标与变焦的不相关变动；动态换字、滚动容器、画幅和源码变更均重新测量。 */
export async function cachedHtmlLayout(
  source: string,
  { aspectRatio, widthPx, heightPx }: FrameViewport,
  { svg, scrolls }: HtmlLayoutProbe,
  signal: AbortSignal,
  measure: () => Promise<unknown>,
): Promise<HtmlLayout | null> {
  signal.throwIfAborted();
  const key =
    sha256(source) +
    '/' +
    aspectRatio +
    '/' +
    widthPx +
    'x' +
    heightPx +
    '/' +
    sha256(svg + JSON.stringify(scrolls));
  let task = layouts.get(key);
  if (!task) {
    task = measure().then((value) => HtmlLayoutSchema.parse(value));
    layouts.set(key, task);
    void task.catch(() => {
      if (layouts.get(key) === task) layouts.delete(key);
    });
    if (layouts.size > MAX_LAYOUTS) {
      const first = layouts.keys().next();
      if (!first.done) layouts.delete(first.value);
    }
  }
  try {
    return await awaitWithAbort(task, signal);
  } catch {
    signal.throwIfAborted();
    return null;
  }
}
