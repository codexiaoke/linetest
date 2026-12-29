import type { WorkDocument } from '@linetest/contracts';
import type { FrameViewport, HtmlLayoutProbe } from '@linetest/scene-runtime';
import { awaitWithAbort } from '../../../infra/abort.js';
import { AppConfigStore } from '../../../infra/config/config-store.js';
import { findVerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';
import type {
  FrameInspectionInput,
  FrameInspectionResult,
  FrameInspectorPort,
  MotionInspectionInput,
} from '../../../infra/ports.js';
import {
  readAssetBytes,
  compositionAudit,
  compositionSnapshot,
  type CompositionSource,
} from '../../media/index.js';
import { cachedHtmlLayout, clearHtmlLayouts } from '../html-layout-cache.js';
import {
  buildComparisonHtml,
  buildContactSheetHtml,
  CONTACT_SHEET_MAX_EDGE,
  encodeInspectionImage,
  formatTileTime,
  SINGLE_INSPECT_MAX_EDGE,
} from './contact-sheet.js';
import { createElectronRasterizer, withRasterizer } from './electron-rasterizer.js';
import { prepareOffscreenFrames } from './frame-loader.js';
import { checkMotion, motionViewport } from './motion-check.js';
import { measureMotion, sampleCrop, traceableWindow } from './motion-trace.js';
import { runSurfaceSmokeRender } from './smoke-render.js';
import type { FrameRasterizer, InspectionIssues, RasterizerFactory } from './types.js';

type InspectInput = FrameInspectionInput;
type InspectOutput = FrameInspectionResult;

const COMPARISON_ERRORS = {
  missing:
    '找不到这张截图。用 inspect_work 看素材清单里的图片 assetId，或先用 inspect_media 的 importFrom 导入。',
  kind: 'compareWith 只能对照图片素材，这个 assetId 不是图片。先把截图导入成图片素材再对照。',
  unreadable: '读不出这张截图，文件可能损坏或被替换了。换一张截图重新导入再对照。',
  unavailable: '当前环境做不了截图对照。改用 atSec 抽帧，再用 inspect_media 看截图，两边对着比。',
};

/** 只传经作品素材指纹核验的字节给离屏页，不向导演返回本地路径。 */
async function comparisonImage(
  work: WorkDocument,
  assetId: string,
  directory: string | undefined,
  signal: AbortSignal,
) {
  const asset = work.assets.find((item) => item.id === assetId);
  if (!asset) throw new Error(COMPARISON_ERRORS.missing);
  if (asset.kind !== 'image') throw new Error(COMPARISON_ERRORS.kind);
  if (!directory) throw new Error(COMPARISON_ERRORS.unreadable);
  try {
    const { bytes, mimeType } = await readAssetBytes(directory, asset, signal);
    if (mimeType.startsWith('image/')) return bytes;
  } catch {
    signal.throwIfAborted();
  }
  throw new Error(COMPARISON_ERRORS.unreadable);
}

interface CapturedFrame {
  readonly frameIndex: number;
  readonly png: Buffer;
  readonly grid?: ReturnType<typeof sampleCrop>;
  readonly issues: InspectionIssues;
}

async function resolveInspectorFfmpeg(work: WorkDocument, signal: AbortSignal) {
  if (!work.assets.some((asset) => asset.kind === 'video')) return undefined;
  let preferredFfmpeg: string | undefined;
  try {
    preferredFfmpeg = new AppConfigStore().read().ffmpegPath;
  } catch {
    preferredFfmpeg = undefined;
  }
  return findVerifiedFfmpeg(preferredFfmpeg, signal).catch(() => undefined);
}

async function captureInspectedFrames(
  scenes: Awaited<ReturnType<typeof prepareOffscreenFrames>>,
  audit: ReturnType<typeof compositionAudit>,
  { frameIndices, region }: InspectInput,
  rasterizer: FrameRasterizer,
): Promise<CapturedFrame[]> {
  const captured: CapturedFrame[] = [];
  const trace = region && traceableWindow(frameIndices, scenes.prepared.fps);
  for (const frameIndex of frameIndices) {
    const { frame, html, issues } = await scenes.at(frameIndex, 'inspect', rasterizer.callPage);
    // 复用已经解码并按真实宽高合成的帧；占位层没有原片内容，不能据此报遮挡。
    if (audit.enabled) {
      const missing = new Set(
        issues.filter((i) => i.kind === 'media_decode_failed').flatMap((i) => i.elementIds),
      );
      const visible = missing.size
        ? { ...frame, layers: frame.layers.filter((l) => !missing.has(l.clipId)) }
        : frame;
      issues.push(...audit.inspect(visible, { compositionOnly: true }));
    }
    let grid: ReturnType<typeof sampleCrop>;
    const observe = trace && !issues.some((i) => i.kind === 'media_decode_failed');
    const png = await rasterizer.capture(
      html,
      region,
      observe
        ? (image) => {
            grid = sampleCrop(image);
          }
        : undefined,
    );
    captured.push({ frameIndex, png, issues, grid });
  }
  return captured;
}

async function buildInspectionResponse(
  captured: readonly CapturedFrame[],
  work: WorkDocument,
  viewport: FrameViewport,
  rasterizer: FrameRasterizer,
): Promise<InspectOutput> {
  if (captured.length === 1) {
    const only = captured[0];
    if (!only) return { frames: [] };
    const image = await encodeInspectionImage(only.png, SINGLE_INSPECT_MAX_EDGE);
    return { frames: [{ frameIndex: only.frameIndex, image, issues: only.issues }] };
  }
  // 多帧请求合并为单张带时间码与 `#帧号` 角标的网格拼图，避免返回多张大图导致模型上下文膨胀。
  const sheetHtml = buildContactSheetHtml(
    captured.map(({ frameIndex, png }) => ({
      frameIndex,
      label: formatTileTime(frameIndex, work.fps),
      dataUrl: 'data:image/png;base64,' + png.toString('base64'),
    })),
    viewport,
  );
  const sheetPng = await rasterizer.capture(sheetHtml);
  const contactSheet = await encodeInspectionImage(sheetPng, CONTACT_SHEET_MAX_EDGE);
  return {
    frames: captured.map(({ frameIndex, issues }) => ({ frameIndex, issues })),
    contactSheet,
    motionTrace: measureMotion(captured.map((f) => f.grid)),
  };
}

/** 逐个抽取请求顺序中的真实画面，多帧自动拼成单张带帧号网格图，与排版检查一并返回。 */
export class OffscreenFrameInspector implements FrameInspectorPort {
  constructor(private readonly factory?: RasterizerFactory) {}
  private layoutWindow?: { key: string; page: Promise<FrameRasterizer>; life: AbortController };
  private readonly measurements = new Map<AbortSignal, () => void>();
  private layoutSession = new AbortController();

  /** 专用离屏页只在未命中缓存时懒加载，按作品释放。取消或超时销毁卡住的页面。 */
  clearHtmlLayouts(): void {
    this.layoutSession.abort();
    this.layoutSession = new AbortController();
    clearHtmlLayouts();
    this.closeLayoutWindow();
  }

  private closeLayoutWindow(): void {
    this.layoutWindow?.life.abort();
    void this.layoutWindow?.page.then(
      (page) => page.dispose(),
      () => {},
    );
    delete this.layoutWindow;
  }

  /** 从入口计时，排队和等其他窗口的同布局结果也计入三秒期限。外部取消继续向上传递。 */
  async measureHtml(
    source: string,
    view: FrameViewport,
    probe: HtmlLayoutProbe,
    signal: AbortSignal,
  ) {
    const stop = AbortSignal.any([signal, this.layoutSession.signal, AbortSignal.timeout(3000)]);
    try {
      return await cachedHtmlLayout({ source, viewport: view, probe, signal: stop }, (item) =>
        this.measureOnPage(view, item, stop),
      );
    } catch (error) {
      signal.throwIfAborted();
      if (!stop.aborted) throw error;
      return null;
    }
  }

  private async measureOnPage(view: FrameViewport, probe: HtmlLayoutProbe, signal: AbortSignal) {
    // 同一页只允许一个测量树。最多保留 16 个在途布局，过期或被取代的槽位立刻移除。
    if (this.measurements.size >= 16) throw new Error('界面测量队列已满');
    const ready = new Promise<void>((start) => {
      if (!this.measurements.size) start();
      this.measurements.set(signal, start);
    });
    try {
      await awaitWithAbort(ready, signal);
      signal.throwIfAborted();
      const key = `${view.widthPx}x${view.heightPx}`;
      if (this.layoutWindow?.key !== key) {
        this.closeLayoutWindow();
        const life = new AbortController();
        const page = Promise.resolve((this.factory ?? createElectronRasterizer)(view, life.signal));
        this.layoutWindow = { key, page, life };
      }
      const current = this.layoutWindow;
      const stop = AbortSignal.any([signal, current.life.signal]);
      try {
        const page = await awaitWithAbort(current.page, stop);
        stop.throwIfAborted();
        if (!page.callPage) throw new Error('离屏窗口不支持界面测量');
        return await awaitWithAbort(page.callPage('measureHtmlLayout', probe), stop);
      } catch (error) {
        if (this.layoutWindow === current) this.closeLayoutWindow();
        throw error;
      }
    } finally {
      this.releaseMeasurementSlot(signal);
    }
  }

  private releaseMeasurementSlot(signal: AbortSignal): void {
    const first = this.measurements.keys().next().value === signal;
    this.measurements.delete(signal);
    const next = this.measurements.values().next().value;
    if (!first || !next) return;
    // 超时后先让本轮到期的排队请求收到取消信号，防止它们再逐个创建窗口。
    if (signal.aborted) setImmediate(next);
    else next();
  }

  async inspect(
    work: WorkDocument,
    input: InspectInput,
    signal: AbortSignal,
    ...rest: [
      workDirectory?: string,
      stagedSources?: ReadonlyMap<string, string>,
      analysis?: CompositionSource,
    ]
  ): Promise<InspectOutput> {
    const [workDirectory, stagedSources, analysis] = rest;
    const { compareWith } = input;
    const screenshot = compareWith
      ? await comparisonImage(work, compareWith.assetId, workDirectory, signal)
      : undefined;
    const aspectRatio = input.aspectRatio ?? work.aspectRatio;
    const portrait = aspectRatio === '9:16';
    const viewport: FrameViewport = {
      aspectRatio,
      ...(compareWith?.ignoreCamera && { ignoreHtmlCamera: true }),
      widthPx: portrait ? 1080 : 1920,
      heightPx: portrait ? 1920 : 1080,
    };
    const ffmpeg = await resolveInspectorFfmpeg(work, signal);
    const scenes = await prepareOffscreenFrames(work, viewport, signal, {
      directory: workDirectory,
      allowExternal: false,
      ffmpeg,
      stagedSources,
    });
    const audit = compositionAudit(scenes.prepared, compositionSnapshot(work, analysis));
    const missingSource = Object.entries(scenes.customSceneErrors)[0];
    if (missingSource) {
      throw new Error(`自定义画面无法抽帧（${missingSource[0]}）：${missingSource[1]}`);
    }
    return withRasterizer(
      viewport,
      signal,
      async (rasterizer) => {
        // 同批共用一次准备和一个离屏页。逐组压成拼图，避免同时持有全部原始位图。
        if (input.sheets) {
          const frames: InspectOutput['frames'] = [];
          const sheets: NonNullable<InspectOutput['sheets']> = [];
          for (const part of input.sheets) {
            signal.throwIfAborted();
            const frameIndices = input.frameIndices.slice(
              frames.length,
              frames.length + part.frameCount,
            );
            const captured = await captureInspectedFrames(
              scenes,
              audit,
              { frameIndices, region: part.region },
              rasterizer,
            );
            const group = await buildInspectionResponse(captured, work, viewport, rasterizer);
            const image = group.contactSheet ?? group.frames[0]?.image;
            if (!image) throw new Error('批量预览缺少画面');
            sheets.push({ ...part, image, motionTrace: group.motionTrace });
            for (const { frameIndex, issues } of group.frames) frames.push({ frameIndex, issues });
          }
          return { frames, sheets };
        }
        const captured = await captureInspectedFrames(scenes, audit, input, rasterizer);
        const frame = captured[0];
        if (screenshot && frame) {
          if (!rasterizer.callPage) throw new Error(COMPARISON_ERRORS.unavailable);
          const { data } = await rasterizer.callPage('inspectImage', screenshot).catch(() => {
            signal.throwIfAborted();
            throw new Error(COMPARISON_ERRORS.unreadable);
          });
          const html = buildComparisonHtml(frame.png, data, viewport, compareWith?.region);
          const png = await rasterizer.capture(html);
          return buildInspectionResponse([{ ...frame, png }], work, viewport, rasterizer);
        }
        return buildInspectionResponse(captured, work, viewport, rasterizer);
      },
      { factory: this.factory },
    );
  }

  /** 一次体检只准备一次场景，整个帧窗共用同一离屏页。 */
  async inspectMotion(work: WorkDocument, input: MotionInspectionInput, signal: AbortSignal) {
    const viewport = motionViewport(input.aspectRatio);
    const scenes = await prepareOffscreenFrames(work, viewport, signal, {
      directory: input.directory,
      stagedSources: input.stagedSources,
      ffmpeg: await resolveInspectorFfmpeg(work, signal),
    });
    const missing = Object.entries(scenes.customSceneErrors)[0];
    if (missing) throw new Error(`自定义画面无法体检（${missing[0]}）：${missing[1]}`);
    // 失败走 finally，取消还需立即销毁窗口，唤醒未结算的页面调用。
    return withRasterizer(
      viewport,
      signal,
      (rasterizer) => checkMotion(scenes, input, rasterizer, signal),
      { factory: this.factory },
    );
  }

  /** 仅借用可取消的离屏页解码，实际输出大小由原图决定，与窗口尺寸无关。 */
  inspectImage(bytes: Uint8Array, signal: AbortSignal) {
    return withRasterizer(
      { aspectRatio: '16:9', widthPx: 16, heightPx: 9 },
      signal,
      async ({ callPage }) => {
        if (!callPage) throw new Error('离屏图片解码尚未接通');
        return callPage('inspectImage', bytes);
      },
      { factory: this.factory },
    );
  }

  /** 在隐藏离屏页中对 Canvas 2D / Three.js 源码做真实渲染冒烟（首帧与中点帧），及时拦截运行期错误。 */
  smokeRenderSurface(
    ...args: Parameters<NonNullable<FrameInspectorPort['smokeRenderSurface']>>
  ): ReturnType<NonNullable<FrameInspectorPort['smokeRenderSurface']>> {
    const [request] = args;
    return runSurfaceSmokeRender({
      ...request,
      factory: this.factory,
    });
  }
}
