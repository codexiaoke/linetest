import { prepareCameraCommit } from './camera-commit.js';
import type { OffscreenControls, SurfaceSlotDescriptor } from './protocol.js';
import { ensureSurfaceHost, getCompiledScene } from './surface-host.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const XHTML_NS = 'http://www.w3.org/1999/xhtml';

interface MountedSurfaceSlot {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
}

interface StagedSurfaceFrame {
  readonly slot: SurfaceSlotDescriptor;
  readonly source: HTMLCanvasElement;
  readonly pixels32: Uint32Array;
}

let lastSceneHtml: string | undefined;
let lastSlotSignature = '';
const mountedSurfaceSlots = new Map<string, MountedSurfaceSlot>();
const lastSurfacePixels = new Map<string, Uint32Array>();
const stagingCanvases: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D }[] = [];
let preparedCommit: (() => void) | undefined;
let preparedPredecodedImages: HTMLImageElement[] = [];
const prewarmedFonts = new Set<string>();

const nextPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

function releaseImageElements(images: HTMLImageElement[]): void {
  for (const image of images) image.src = '';
  images.length = 0;
}

function clearPreparedCommit(): void {
  preparedCommit = undefined;
  releaseImageElements(preparedPredecodedImages);
}

function resetMountedSceneState(): void {
  lastSceneHtml = undefined;
  lastSlotSignature = '';
  mountedSurfaceSlots.clear();
  lastSurfacePixels.clear();
}

function pixelsEqual32(a: Uint32Array, b: Uint32Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function collectHtmlImageUrls(html: string): Set<string> {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const urls = new Set<string>();
  for (const el of tpl.content.querySelectorAll('image')) {
    const href = el.getAttribute('href') ?? el.getAttribute('xlink:href');
    if (href) urls.add(href);
  }
  for (const el of tpl.content.querySelectorAll('img')) {
    const src = el.getAttribute('src');
    if (src) urls.add(src);
  }
  return urls;
}

/**
 * 在不触动 `#scene` 真实 DOM 的前提下，预解码 HTML 中的全部 SVG `<image>` 与 HTML `<img>` 资源，
 * 并保留解码后的图像引用直至 DOM 原子提交完成，避免 Blink 在挂载 `<image>` 前回收解码位图。
 */
async function predecodeHtmlImages(html: string): Promise<HTMLImageElement[]> {
  if (!html.includes('<image') && !html.includes('<img')) return [];
  const urls = collectHtmlImageUrls(html);
  if (urls.size === 0) return [];
  const decoded: HTMLImageElement[] = [];
  try {
    await Promise.all(
      [...urls].map(async (src) => {
        const image = new Image();
        image.src = src;
        decoded.push(image);
        await image.decode();
      }),
    );
    return decoded;
  } catch (error) {
    releaseImageElements(decoded);
    throw error;
  }
}

function getStagingCanvas(
  index: number,
  width: number,
  height: number,
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  let entry = stagingCanvases[index];
  if (!entry) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('无法创建离屏暂存画布上下文');
    entry = { canvas, ctx };
    stagingCanvases[index] = entry;
  }
  if (entry.canvas.width !== width || entry.canvas.height !== height) {
    entry.canvas.width = width;
    entry.canvas.height = height;
  }
  return entry;
}

/** 在修改可见 DOM 前，提前触发 HTML 中声明的 font-family 加载并等待 document.fonts.ready，消除首帧字体闪烁。 */
async function prewarmFontsForHtml(html: string): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return;
  const families = new Set<string>();
  for (const match of html.matchAll(/font-family\s*:\s*([^;}"']+)/gi)) {
    const raw = match[1]
      ?.split(',')[0]
      ?.trim()
      .replace(/^['"]|['"]$/g, '');
    if (
      raw &&
      raw.length <= 48 &&
      !/^(?:sans-serif|serif|monospace|system-ui|inherit|initial|unset|var\()/i.test(raw) &&
      !prewarmedFonts.has(raw)
    ) {
      families.add(raw);
    }
  }
  if (families.size > 0 && typeof document.fonts.load === 'function') {
    await Promise.allSettled(
      [...families].slice(0, 6).map(async (family) => {
        prewarmedFonts.add(family);
        await document.fonts.load(`16px "${family}"`);
      }),
    );
  }
  await document.fonts.ready;
}

async function prewarmAssetsForHtml(html: string): Promise<HTMLImageElement[]> {
  const predecoded = await predecodeHtmlImages(html);
  try {
    await prewarmFontsForHtml(html);
    return predecoded;
  } catch (error) {
    releaseImageElements(predecoded);
    throw error;
  }
}

function requireSceneElement(widthPx: number, heightPx: number): HTMLElement {
  const scene = document.getElementById('scene');
  if (!scene || innerWidth !== widthPx || innerHeight !== heightPx) {
    throw new Error('离屏画布尺寸与成片视口不一致');
  }
  return scene;
}

export async function renderSceneHtml(
  html: string,
  widthPx: number,
  heightPx: number,
): Promise<void> {
  clearPreparedCommit();
  resetMountedSceneState();
  const scene = requireSceneElement(widthPx, heightPx);
  const predecoded = await prewarmAssetsForHtml(html);
  try {
    // 主动卸载上一帧 DOM 与 SVG image 引用，避免长视频抽帧时 Blink 图像缓存不断堆积。
    scene.replaceChildren();
    scene.innerHTML = html;
    scene.getBoundingClientRect();
    await document.fonts.ready;
    lastSceneHtml = html;
  } finally {
    releaseImageElements(predecoded);
  }
  await nextPaint();
  await nextPaint();
}

function createSurfaceSlotCanvas(slot: SurfaceSlotDescriptor): {
  fo: SVGForeignObjectElement;
  mounted: MountedSurfaceSlot;
} {
  const fo = document.createElementNS(SVG_NS, 'foreignObject');
  fo.setAttribute('x', String(slot.box.x));
  fo.setAttribute('y', String(slot.box.y));
  fo.setAttribute('width', String(slot.box.width));
  fo.setAttribute('height', String(slot.box.height));
  const canvas = document.createElementNS(XHTML_NS, 'canvas') as HTMLCanvasElement;
  canvas.width = slot.surface.width;
  canvas.height = slot.surface.height;
  canvas.style.display = 'block';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.margin = '0';
  canvas.style.padding = '0';
  canvas.style.border = '0';
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建离屏表面槽位 2D 上下文');
  fo.appendChild(canvas);
  return { fo, mounted: { canvas, ctx } };
}

function mountSurfaceSlots(
  scene: HTMLElement,
  html: string,
  slotSignature: string,
  surfaces: readonly SurfaceSlotDescriptor[],
): void {
  resetMountedSceneState();
  scene.replaceChildren();
  scene.innerHTML = html;
  const runtimeGroups = [...scene.querySelectorAll('g[data-surface-runtime]')];
  for (const slot of surfaces) {
    const matches = runtimeGroups.filter(
      (el) => el.getAttribute('data-element-id') === slot.clipId,
    );
    if (matches.length !== 1 || !matches[0])
      throw new Error('离屏表面槽位定位失败：' + slot.clipId);
    const { fo, mounted } = createSurfaceSlotCanvas(slot);
    matches[0].replaceChildren(fo);
    mountedSurfaceSlots.set(slot.clipId, mounted);
  }
  lastSceneHtml = html;
  lastSlotSignature = slotSignature;
}

function drawStagedSurfaces(staged: readonly StagedSurfaceFrame[]): void {
  for (const { slot, source, pixels32 } of staged) {
    const target = mountedSurfaceSlots.get(slot.clipId);
    if (!target) throw new Error('离屏表面槽位缺失：' + slot.clipId);
    if (
      target.canvas.width !== slot.surface.width ||
      target.canvas.height !== slot.surface.height
    ) {
      target.canvas.width = slot.surface.width;
      target.canvas.height = slot.surface.height;
    }
    target.ctx.globalCompositeOperation = 'copy';
    target.ctx.drawImage(source, 0, 0, target.canvas.width, target.canvas.height);
    const cached = lastSurfacePixels.get(slot.clipId);
    if (cached && cached.length === pixels32.length) cached.set(pixels32);
    else lastSurfacePixels.set(slot.clipId, new Uint32Array(pixels32));
  }
}

async function stageSurfacesAndCompare(
  surfaces: readonly SurfaceSlotDescriptor[],
  initialIdentical: boolean,
): Promise<{ staged: StagedSurfaceFrame[]; allIdentical: boolean }> {
  const host = ensureSurfaceHost();
  const staged: StagedSurfaceFrame[] = [];
  let allIdentical = initialIdentical;
  for (let i = 0; i < surfaces.length; i++) {
    const slot = surfaces[i];
    if (!slot) continue;
    const compiledSource = getCompiledScene(slot.surface.path);
    if (!compiledSource) throw new Error('离屏页缺少已缓存源码：' + slot.surface.path);
    const { canvas: staging, ctx: stagingCtx } = getStagingCanvas(
      i,
      slot.surface.width,
      slot.surface.height,
    );
    await host.withRenderedFrame(slot.surface, compiledSource, (rendered) => {
      stagingCtx.globalCompositeOperation = 'copy';
      stagingCtx.drawImage(rendered, 0, 0, staging.width, staging.height);
    });
    const raw = stagingCtx.getImageData(0, 0, staging.width, staging.height).data;
    const pixels32 = new Uint32Array(raw.buffer, raw.byteOffset, raw.byteLength >>> 2);
    const prev = allIdentical ? lastSurfacePixels.get(slot.clipId) : undefined;
    if (allIdentical && (!prev || !pixelsEqual32(pixels32, prev))) allIdentical = false;
    staged.push({ slot, source: staging, pixels32 });
  }
  return { staged, allIdentical };
}

/**
 * 阶段 1（无 DOM 副作用）：在修改可见 `#scene` 之前完成图片预解码、字体就绪、SurfaceHost 离屏绘制与逐像素比对。
 */
export async function prepareSceneFrame(
  html: string,
  widthPx: number,
  heightPx: number,
  surfaces: readonly SurfaceSlotDescriptor[] = [],
): Promise<boolean> {
  clearPreparedCommit();
  const scene = requireSceneElement(widthPx, heightPx);
  if (surfaces.length === 0) {
    const previous = mountedSurfaceSlots.size === 0 ? lastSceneHtml : undefined;
    if (previous === html) return false;
    const update = previous === undefined ? undefined : prepareCameraCommit(scene, previous, html);
    if (update === false) return false;
    if (update) await prewarmFontsForHtml(html);
    else preparedPredecodedImages = await prewarmAssetsForHtml(html);
    preparedCommit = () => {
      try {
        if (update) update();
        else {
          resetMountedSceneState();
          scene.replaceChildren();
          scene.innerHTML = html;
          scene.getBoundingClientRect();
        }
        lastSceneHtml = html;
      } finally {
        releaseImageElements(preparedPredecodedImages);
      }
    };
    return true;
  }

  const slotSignature = surfaces
    .map(
      (s) =>
        `${s.clipId}:${s.box.x},${s.box.y},${s.box.width},${s.box.height}:${s.surface.width}x${s.surface.height}`,
    )
    .join('|');
  const needsRemount =
    html !== lastSceneHtml ||
    slotSignature !== lastSlotSignature ||
    mountedSurfaceSlots.size !== surfaces.length;
  const predecoded = needsRemount ? await prewarmAssetsForHtml(html) : [];
  let stagedResult: { staged: StagedSurfaceFrame[]; allIdentical: boolean };
  try {
    stagedResult = await stageSurfacesAndCompare(
      surfaces,
      !needsRemount && lastSurfacePixels.size === surfaces.length,
    );
  } catch (error) {
    releaseImageElements(predecoded);
    throw error;
  }
  if (stagedResult.allIdentical) {
    releaseImageElements(predecoded);
    return false;
  }
  preparedPredecodedImages = predecoded;
  preparedCommit = () => {
    try {
      if (needsRemount) mountSurfaceSlots(scene, html, slotSignature, surfaces);
      drawStagedSurfaces(stagedResult.staged);
      scene.getBoundingClientRect();
    } finally {
      releaseImageElements(preparedPredecodedImages);
    }
  };
  return true;
}

/** 阶段 2（纯同步原子提交）：立即执行 `prepareSceneFrame` 暂存的 DOM/Canvas 提交。 */
export function commitPreparedScene(): void {
  const commit = preparedCommit;
  preparedCommit = undefined;
  if (!commit) throw new Error('没有已准备好的离屏帧可提交');
  commit();
}

/** 渲染帧 HTML 并在离屏 DOM 内直接挂载可编程画布槽位，复用两阶段提交入口。 */
export async function renderSceneWithSurfaces(
  ...args: Parameters<OffscreenControls['renderSceneWithSurfaces']>
): Promise<boolean> {
  const [html, widthPx, heightPx, surfaces, waitForPaint = true] = args;
  const changed = await prepareSceneFrame(html, widthPx, heightPx, surfaces);
  if (!changed) return false;
  commitPreparedScene();
  if (waitForPaint) {
    await nextPaint();
    await nextPaint();
  }
  return true;
}

export function disposeFrameCaptureResources(): void {
  stagingCanvases.length = 0;
  clearPreparedCommit();
  resetMountedSceneState();
}
