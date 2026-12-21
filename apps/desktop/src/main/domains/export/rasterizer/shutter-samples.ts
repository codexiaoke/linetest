import type { FrameRasterizer, RawCaptureResult } from './types.js';

type RawCapture = NonNullable<FrameRasterizer['captureRaw']>;

// 快门细分后新的外侧样本可能正好是前一档的内侧样本，中间最多隔三次抓帧。
const MAX_SAMPLES = 4;
const MAX_BYTES = 40 * 1024 * 1024;

/** 仅复用完整匹配的倾斜底图。命中时页面不提交，paint 去重仍须比较窗口实际挂载的那张图。 */
export function cacheShutterSamples(
  capture: (...args: Parameters<RawCapture>) => Promise<RawCaptureResult>,
  signal: AbortSignal,
) {
  const samples = new Map<string, Buffer>();
  let last: Buffer | undefined;
  function clear() {
    samples.clear();
    last = undefined;
  }
  const captureRaw: RawCapture = async (html, surfaces) => {
    signal.throwIfAborted();
    if (
      surfaces?.length ||
      html.includes('data-lt-pointer=') ||
      !/<div data-lt-camera="" style="[^"]*transform:perspective\(/.test(html)
    ) {
      clear();
      return capture(html, surfaces);
    }
    const bytes = samples.get(html);
    if (bytes) {
      // 跳回旧样本仍然切换了画面，只有连续取同一张图才能让下游复用上一帧编码。
      const reused = bytes === last;
      last = bytes;
      return { bytes, reused };
    }
    const result = await capture(html, surfaces);
    // 每项按完整 BGRA 与最坏 UTF-16 文本计费，超出上限的画幅沿用单帧路径。
    if ((result.bytes.length + html.length * 2) * MAX_SAMPLES > MAX_BYTES) {
      clear();
      return result;
    }
    const first = samples.keys().next();
    if (samples.size >= MAX_SAMPLES && !first.done) samples.delete(first.value);
    samples.set(html, result.bytes);
    last = result.bytes;
    return result;
  };
  return { captureRaw, clear };
}
