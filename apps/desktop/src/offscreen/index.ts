import {
  AudioBufferSource,
  BufferTarget,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
  Mp4OutputFormat,
  Output,
  Quality,
  VideoSample,
  VideoSampleSource,
} from 'mediabunny';
import type { FrameSurface } from '@linetest/scene-runtime';
import { measureHtmlLayout, SurfaceHost } from '@linetest/scene-runtime/browser';
import {
  AUDIO_MIX_SAMPLE_RATE,
  gainAmplitude,
  scheduleClip,
  resolveAudioMix,
} from '../renderer/features/preview/audio-schedule.js';
import { loadCompositionModels, detectComposition } from './composition.js';
import { normalizeMixedAudio } from './audio-loudness.js';
import type { AudioMixClip, OffscreenControls, SurfaceSlotDescriptor } from './protocol.js';

declare global {
  interface Window {
    __linetestOffscreen: OffscreenControls;
    __linetestOffscreenBridge?: {
      onCall(
        listener: (payload: { id: number; method: string; args: unknown[] }) => void,
      ): () => void;
      reply(
        payload:
          { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string },
      ): void;
    };
  }
}

const nextPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toArrayBufferView(png: Uint8Array | string): Uint8Array<ArrayBuffer> {
  if (typeof png === 'string') return base64ToBytes(png);
  if (
    png.buffer instanceof ArrayBuffer &&
    png.byteOffset === 0 &&
    png.byteLength === png.buffer.byteLength
  ) {
    return png as Uint8Array<ArrayBuffer>;
  }
  const copy = new Uint8Array(new ArrayBuffer(png.byteLength));
  copy.set(png);
  return copy;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const XHTML_NS = 'http://www.w3.org/1999/xhtml';

interface MountedSurfaceSlot {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
}

const compiledScenes = new Map<string, string>();
let lastSceneHtml: string | undefined;
let lastSlotSignature = '';
const mountedSurfaceSlots = new Map<string, MountedSurfaceSlot>();
const lastSurfacePixels = new Map<string, Uint32Array>();
const stagingCanvases: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D }[] = [];
let preparedCommit: (() => void) | undefined;
let preparedPredecodedImages: HTMLImageElement[] = [];

function releaseImageElements(images: HTMLImageElement[]) {
  for (const image of images) image.src = '';
  images.length = 0;
}

function clearPreparedCommit() {
  preparedCommit = undefined;
  releaseImageElements(preparedPredecodedImages);
}

function resetMountedSceneState() {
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

/**
 * 在不触动 `#scene` 真实 DOM 的前提下，预解码 HTML 中的全部 SVG `<image>` 与 HTML `<img>` 资源，
 * 并保留解码后的图像引用直至 DOM 原子提交完成，避免 Blink 在挂载 `<image>` 前回收解码位图导致首帧缺图或二次重绘。
 */
async function predecodeHtmlImages(html: string): Promise<HTMLImageElement[]> {
  if (!html.includes('<image') && !html.includes('<img')) return [];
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

const prewarmedFonts = new Set<string>();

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

async function mountSceneHtml(
  html: string,
  widthPx: number,
  heightPx: number,
): Promise<HTMLElement> {
  const scene = document.getElementById('scene');
  if (!scene || innerWidth !== widthPx || innerHeight !== heightPx)
    throw new Error('离屏画布尺寸与成片视口不一致');
  const predecoded = await predecodeHtmlImages(html);
  try {
    await prewarmFontsForHtml(html);
    // 主动卸载上一帧 DOM 与 SVG image 引用，避免长视频抽帧时 Blink 图像缓存不断堆积。
    scene.replaceChildren();
    scene.innerHTML = html;
    scene.getBoundingClientRect();
    await document.fonts.ready;
    lastSceneHtml = html;
  } finally {
    releaseImageElements(predecoded);
  }
  return scene;
}

async function renderSceneHtml(html: string, widthPx: number, heightPx: number) {
  clearPreparedCommit();
  resetMountedSceneState();
  await mountSceneHtml(html, widthPx, heightPx);
  await nextPaint();
  await nextPaint();
}

async function loadCompiledScene(path: string, compiledSource: string) {
  compiledScenes.set(path, compiledSource);
}

/**
 * 阶段 1（无 DOM 副作用）：在修改可见 `#scene` 之前完成图片预解码、字体就绪、SurfaceHost 离屏绘制与逐像素比对。
 * 供主进程在收到 `true` 后再精准挂接 `paint` 等待器并调用 `commitPreparedScene`，彻底消除 Stage 1 异步等待期间被残留 `paint` 抢先满足的竞态。
 */
async function prepareSceneFrame(
  html: string,
  widthPx: number,
  heightPx: number,
  surfaces: readonly SurfaceSlotDescriptor[] = [],
): Promise<boolean> {
  clearPreparedCommit();
  const scene = document.getElementById('scene');
  if (!scene || innerWidth !== widthPx || innerHeight !== heightPx)
    throw new Error('离屏画布尺寸与成片视口不一致');

  if (surfaces.length === 0) {
    if (mountedSurfaceSlots.size === 0 && lastSceneHtml === html) {
      return false;
    }
    const predecoded = await predecodeHtmlImages(html);
    try {
      await prewarmFontsForHtml(html);
    } catch (error) {
      releaseImageElements(predecoded);
      throw error;
    }
    preparedPredecodedImages = predecoded;
    preparedCommit = () => {
      try {
        resetMountedSceneState();
        scene.replaceChildren();
        scene.innerHTML = html;
        scene.getBoundingClientRect();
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

  // 阶段 1：所有异步准备工作在修改可见 DOM 之前完成，避免触发半成品 paint 事件。
  let predecoded: HTMLImageElement[] = [];
  if (needsRemount) {
    predecoded = await predecodeHtmlImages(html);
    try {
      await prewarmFontsForHtml(html);
    } catch (error) {
      releaseImageElements(predecoded);
      throw error;
    }
  }
  const host = ensureSurfaceHost();
  const staged: {
    slot: SurfaceSlotDescriptor;
    source: HTMLCanvasElement;
    pixels32: Uint32Array;
  }[] = [];
  let allSurfacesIdentical = !needsRemount && lastSurfacePixels.size === surfaces.length;
  try {
    for (let i = 0; i < surfaces.length; i++) {
      const slot = surfaces[i];
      if (!slot) continue;
      const compiledSource = compiledScenes.get(slot.surface.path);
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
      if (allSurfacesIdentical) {
        const prev = lastSurfacePixels.get(slot.clipId);
        if (!prev || !pixelsEqual32(pixels32, prev)) {
          allSurfacesIdentical = false;
        }
      }
      staged.push({ slot, source: staging, pixels32 });
    }
  } catch (error) {
    releaseImageElements(predecoded);
    throw error;
  }

  // 外层 HTML 与全部动态表面逐像素完全一致时，直接跳过 DOM 重绘与 paint 等待，复用上一帧位图。
  if (allSurfacesIdentical) {
    releaseImageElements(predecoded);
    return false;
  }

  preparedPredecodedImages = predecoded;
  preparedCommit = () => {
    try {
      // 阶段 2：单次同步 DOM/Canvas 原子提交（无任何 await）。
      if (needsRemount) {
        resetMountedSceneState();
        scene.replaceChildren();
        scene.innerHTML = html;
        const runtimeGroups = [...scene.querySelectorAll('g[data-surface-runtime]')];
        for (const slot of surfaces) {
          const matches = runtimeGroups.filter(
            (el) => el.getAttribute('data-element-id') === slot.clipId,
          );
          if (matches.length !== 1 || !matches[0]) {
            throw new Error('离屏表面槽位定位失败：' + slot.clipId);
          }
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
          matches[0].replaceChildren(fo);
          mountedSurfaceSlots.set(slot.clipId, { canvas, ctx });
        }
        lastSceneHtml = html;
        lastSlotSignature = slotSignature;
      }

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
        if (cached && cached.length === pixels32.length) {
          cached.set(pixels32);
        } else {
          lastSurfacePixels.set(slot.clipId, new Uint32Array(pixels32));
        }
      }
      scene.getBoundingClientRect();
    } finally {
      releaseImageElements(preparedPredecodedImages);
    }
  };
  return true;
}

/** 阶段 2（纯同步原子提交）：立即执行 `prepareSceneFrame` 暂存的 DOM/Canvas 提交。 */
function commitPreparedScene(): void {
  const commit = preparedCommit;
  preparedCommit = undefined;
  if (!commit) throw new Error('没有已准备好的离屏帧可提交');
  commit();
}

/**
 * 渲染帧 HTML 并在离屏 DOM 内直接挂载可编程画布槽位：
 * 复用两阶段 `prepareSceneFrame` + `commitPreparedScene`，保持兼容旧调用入口。
 */
async function renderSceneWithSurfaces(
  html: string,
  widthPx: number,
  heightPx: number,
  surfaces: readonly SurfaceSlotDescriptor[],
  waitForPaint = true,
): Promise<boolean> {
  const changed = await prepareSceneFrame(html, widthPx, heightPx, surfaces);
  if (!changed) return false;
  commitPreparedScene();
  if (waitForPaint) {
    await nextPaint();
    await nextPaint();
  }
  return true;
}

function isOpaque(canvas: HTMLCanvasElement) {
  const drawing = canvas.getContext('2d');
  if (!drawing) throw new Error('离屏表面缺少读出画布');
  const pixels = drawing.getImageData(0, 0, canvas.width, canvas.height).data;
  for (let alpha = 3; alpha < pixels.length; alpha += 4) {
    if (pixels[alpha] !== 255) return false;
  }
  return true;
}

async function startEncoding(input: Parameters<OffscreenControls['encodeMp4WebCodecs']>[0]) {
  const { widthPx, heightPx, fpsNumerator, fpsDenominator, totalFrames, targetLufs, duckGainDb } =
    input;
  const format = new Mp4OutputFormat();
  const frameRate = fpsNumerator / fpsDenominator;
  const quality = new Quality('high');
  const codec = await getFirstEncodableVideoCodec(format.getSupportedVideoCodecs(), {
    width: widthPx,
    height: heightPx,
    frameRate,
    quality,
  });
  if (!codec) throw new Error('此环境没有可用的 MP4 WebCodecs 视频编码器');
  const target = new BufferTarget();
  const output = new Output({ format, target });
  const canvas = document.createElement('canvas');
  canvas.width = widthPx;
  canvas.height = heightPx;
  const drawing = canvas.getContext('2d');
  if (!drawing) throw new Error('无法创建逐帧编码画布');
  const video = new VideoSampleSource({ codec, quality });
  output.addVideoTrack(video, { frameRate });
  const audio = input.hasAudio ? await createAudioMix(totalFrames / frameRate, format) : undefined;
  if (audio) output.addAudioTrack(audio.track);
  await output.start();

  // 只保留当前已合成画布。绝对帧号决定时间戳，静止帧也必须逐一交给编码器。
  let nextIndex = 0;
  let canReusePng = false;
  const seconds = (index: number) => (index * fpsDenominator) / fpsNumerator;
  async function addCanvasFrame(frameIndex: number, source: HTMLCanvasElement) {
    const timestamp = seconds(frameIndex);
    // VideoSample 从画布构造 VideoFrame。等待编码器接收后立即关闭样本及其底层 VideoFrame。
    const sample = new VideoSample(source, {
      timestamp,
      duration: seconds(frameIndex + 1) - timestamp,
    });
    try {
      await video.add(sample);
      nextIndex++;
    } finally {
      sample.close();
    }
  }
  return {
    async addVideoFrame(frameIndex: number, png?: Uint8Array | string) {
      if (frameIndex !== nextIndex || (!canReusePng && !png)) throw new Error('编码帧序列不完整');
      if (png) {
        // 使用 createImageBitmap 并在绘制后立即 close() 释放底层 RGBA/GPU 纹理，避免长成片触发内存缓存膨胀。
        const bitmap = await createImageBitmap(
          new Blob([toArrayBufferView(png)], { type: 'image/png' }),
        );
        try {
          drawing.drawImage(bitmap, 0, 0);
        } finally {
          bitmap.close();
        }
      }
      await addCanvasFrame(frameIndex, canvas);
      canReusePng = true;
    },
    async addSurfaceVideoFrame(frameIndex: number, surface: FrameSurface, compiledSource: string) {
      if (frameIndex !== nextIndex || surface.frameIndex !== frameIndex)
        throw new Error('编码帧序列不完整');
      return ensureSurfaceHost().withRenderedFrame(surface, compiledSource, async (rendered) => {
        // 透明像素须由同一 Chromium 合成管线处理，避免底纹和透明度舍入造成像素差异。
        if (!isOpaque(rendered)) return rendered.toDataURL('image/png');
        if (canReusePng) document.getElementById('scene')?.replaceChildren();
        canReusePng = false;
        await addCanvasFrame(frameIndex, rendered);
      });
    },
    async loadAudioSourceChunk(...args: Parameters<OffscreenControls['loadAudioSourceChunk']>) {
      if (!audio) throw new Error('此导出没有音轨');
      await audio.loadChunk(...args);
    },
    async addAudioClip(...args: Parameters<OffscreenControls['addAudioClip']>) {
      if (!audio) throw new Error('此导出没有音轨');
      audio.add(...args);
    },
    async finishMp4() {
      if (nextIndex !== totalFrames) throw new Error('成片帧数不完整');
      video.close();
      if (audio) {
        const mixed = await audio.render(duckGainDb);
        if (targetLufs !== undefined) normalizeMixedAudio(mixed, targetLufs);
        await audio.track.add(mixed);
        audio.track.close();
      }
      await output.finalize();
      if (!target.buffer?.byteLength) throw new Error('MP4 封装没有产出数据');
      return target.buffer.byteLength;
    },
    readMp4Chunk(offset: number, length: number) {
      if (!target.buffer) throw new Error('成片尚未封装完成');
      const bytes = new Uint8Array(target.buffer, offset, length);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 8192)
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return btoa(binary);
    },
  };
}

async function createAudioMix(durationSeconds: number, format: Mp4OutputFormat) {
  const sampleRate = AUDIO_MIX_SAMPLE_RATE;
  const codec = await getFirstEncodableAudioCodec(format.getSupportedAudioCodecs(), {
    numberOfChannels: 2,
    sampleRate,
  });
  if (!codec) throw new Error('此环境没有可用的 MP4 音频编码器');
  const context = new OfflineAudioContext(2, Math.ceil(durationSeconds * sampleRate), sampleRate);
  const track = new AudioBufferSource({ codec, quality: new Quality('high') });
  const clips: { timing: AudioMixClip; buffer: AudioBuffer; decodedDuration: number }[] = [];
  const sources = new Map<number, AudioBuffer>();
  let pending: { sourceId: number; bytes: Uint8Array<ArrayBuffer>; offset: number } | undefined;
  return {
    track,
    async loadChunk(sourceId: number, totalBytes: number, chunk: Uint8Array) {
      if (sources.has(sourceId)) throw new Error('离屏音频源已解码');
      pending ??= { sourceId, bytes: new Uint8Array(totalBytes), offset: 0 };
      if (
        pending.sourceId !== sourceId ||
        pending.bytes.length !== totalBytes ||
        !chunk.byteLength ||
        pending.offset + chunk.byteLength > totalBytes
      )
        throw new Error('离屏音频源分块不完整');
      pending.bytes.set(chunk, pending.offset);
      pending.offset += chunk.byteLength;
      if (pending.offset === totalBytes) {
        const bytes = pending.bytes;
        pending = undefined;
        sources.set(sourceId, await context.decodeAudioData(bytes.buffer));
      }
    },
    add(clip: AudioMixClip, sourceId: number) {
      const buffer = sources.get(sourceId);
      if (!buffer) throw new Error('离屏音频源尚未加载完成');
      clips.push({ timing: clip, buffer, decodedDuration: buffer.duration });
    },
    async render(duckGainDb: number) {
      sources.clear();
      // 全部音频已解码后再安排底乐，上传顺序不会影响旁白的实际闪避结束点。
      for (const { timing: clip, buffer } of resolveAudioMix(clips, duckGainDb)) {
        const plan = scheduleClip(clip, 0, buffer.duration);
        if (!plan) continue;
        const source = context.createBufferSource();
        source.buffer = buffer;
        if (plan.loop) {
          source.loop = true;
          source.loopStart = plan.loop.start;
          source.loopEnd = plan.loop.end;
        }
        let node: AudioNode = source;
        const trackGainDb = clip.trackGainDb ?? 0;
        if (trackGainDb !== 0) {
          const level = context.createGain();
          level.gain.value = gainAmplitude(trackGainDb);
          node.connect(level);
          node = level;
        }
        // 淡变和人声闪避沿用预览的线性振幅包络，串联增益以保留重叠效果。
        for (const points of [...plan.gains, plan.duck]) {
          if (!points.length) continue;
          const level = context.createGain();
          for (const { time, value, ramp } of points) {
            if (ramp) level.gain.linearRampToValueAtTime(value, time);
            else level.gain.setValueAtTime(value, time);
          }
          node.connect(level);
          node = level;
        }
        node.connect(context.destination);
        source.start(plan.start, plan.offset, plan.duration);
      }
      clips.length = 0;
      return context.startRendering();
    },
  };
}

let encoder: Awaited<ReturnType<typeof startEncoding>> | undefined;
function currentEncoder() {
  if (!encoder) throw new Error('离屏编码器尚未启动');
  return encoder;
}

const videoAssets = new Map<string, { video: HTMLVideoElement; url: string }>();

function waitVideoEvent(video: HTMLVideoElement, event: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (error?: unknown) => {
      clearTimeout(timer);
      video.removeEventListener(event, onReady);
      video.removeEventListener('error', onError);
      if (error) reject(error);
      else resolve();
    };
    const onReady = () => done();
    const onError = () => done(new Error(video.error?.message || '离屏视频解码失败'));
    const timer = setTimeout(() => done(new Error('离屏视频解码超时')), 15_000);
    video.addEventListener(event, onReady);
    video.addEventListener('error', onError);
  });
}

async function loadVideoAsset(assetId: string, mimeType: string, bytesBase64: string) {
  const existing = videoAssets.get(assetId);
  if (existing) return;
  const bytes = Uint8Array.from(atob(bytesBase64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  const loaded = waitVideoEvent(video, 'loadeddata');
  video.src = url;
  try {
    await loaded;
    videoAssets.set(assetId, { video, url });
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

/** seek 向后微移 0.1 毫秒，避开 Chromium 截断 `currentTime` 落到前一帧；须与预览 `video-frames.ts` 同名常量一致。 */
const VIDEO_SEEK_NUDGE_SECONDS = 0.0001;

async function decodeVideoFrame(assetId: string, seconds: number) {
  const entry = videoAssets.get(assetId);
  if (!entry) throw new Error('离屏视频素材尚未加载：' + assetId);
  const { video } = entry;
  const maxTime =
    Number.isFinite(video.duration) && video.duration > 0 ? video.duration - 0.0001 : 0;
  const target = Math.max(0, Math.min(seconds + VIDEO_SEEK_NUDGE_SECONDS, maxTime));
  if (video.seeking || Math.abs(video.currentTime - target) > 0.0001) {
    const seeked = waitVideoEvent(video, 'seeked');
    video.currentTime = target;
    await seeked;
  }
  const widthPx = Math.max(1, video.videoWidth);
  const heightPx = Math.max(1, video.videoHeight);
  const canvas = document.createElement('canvas');
  canvas.width = widthPx;
  canvas.height = heightPx;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建离屏视频取帧画布');
  ctx.drawImage(video, 0, 0, widthPx, heightPx);
  return { dataUrl: canvas.toDataURL('image/png'), widthPx, heightPx };
}

/** 单独绘制到白底，保留原图宽高供导演换算坐标。图片解码、缩放和压缩均不阻塞主进程。 */
async function inspectImage(bytes: Uint8Array<ArrayBuffer>) {
  const bitmap = await createImageBitmap(new Blob([bytes]));
  try {
    const { width, height } = bitmap;
    const scale = Math.min(1, 2000 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建图片画布');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/jpeg', 0.9);
    return { width, height, data: url.slice('data:image/jpeg;base64,'.length) };
  } finally {
    bitmap.close();
  }
}

const surfaceAssets = new Map<string, { mimeType: string; bytes: Uint8Array }>();
let surfaceHost: SurfaceHost | undefined;

function ensureSurfaceHost(): SurfaceHost {
  if (!surfaceHost) {
    surfaceHost = new SurfaceHost({
      async readBytes(assetId) {
        const entry = surfaceAssets.get(assetId);
        if (!entry) throw new Error('离屏自定义画面素材尚未加载：' + assetId);
        return entry;
      },
    });
  }
  return surfaceHost;
}

async function loadSurfaceAsset(assetId: string, mimeType: string, bytesBase64: string) {
  if (surfaceAssets.has(assetId)) return;
  const binary = atob(bytesBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  surfaceAssets.set(assetId, { mimeType, bytes });
}

async function renderSurfaceFrame(surface: FrameSurface, compiledSource: string) {
  return ensureSurfaceHost().renderFrame(surface, compiledSource, {
    format: 'png',
    resolutionScale: 1,
  });
}

window.addEventListener('beforeunload', () => {
  // 每次导出独占窗口，失败或取消销毁窗口时一起释放尚未混音的缓存和分块。
  encoder = undefined;
  surfaceHost?.dispose();
  surfaceHost = undefined;
  surfaceAssets.clear();
  compiledScenes.clear();
  stagingCanvases.length = 0;
  clearPreparedCommit();
  resetMountedSceneState();
});

window.__linetestOffscreen = {
  measureHtmlLayout,
  loadCompositionModels,
  detectComposition,
  renderSceneHtml,
  loadCompiledScene,
  prepareSceneFrame,
  commitPreparedScene,
  renderSceneWithSurfaces,
  inspectImage,
  loadSurfaceAsset,
  renderSurfaceFrame,
  loadVideoAsset,
  decodeVideoFrame,
  async encodeMp4WebCodecs(input) {
    encoder = await startEncoding(input);
  },
  loadAudioSourceChunk: (...args) => currentEncoder().loadAudioSourceChunk(...args),
  addAudioClip: (...args) => currentEncoder().addAudioClip(...args),
  addVideoFrame: (...args) => currentEncoder().addVideoFrame(...args),
  addSurfaceVideoFrame: (...args) => currentEncoder().addSurfaceVideoFrame(...args),
  finishMp4: () => currentEncoder().finishMp4(),
  readMp4Chunk: (...args) => currentEncoder().readMp4Chunk(...args),
};

// 绑定结构化克隆 IPC 调度器，避免主进程反复通过 executeJavaScript 注入巨型脚本字符串。
window.__linetestOffscreenBridge?.onCall((payload) => {
  const bridge = window.__linetestOffscreenBridge;
  if (!bridge) return;
  const target = window.__linetestOffscreen as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const fn = target[payload.method];
  if (typeof fn !== 'function') {
    bridge.reply({ id: payload.id, ok: false, error: '未知离屏调用方法：' + payload.method });
    return;
  }
  Promise.resolve()
    .then(() => fn(...payload.args))
    .then(
      (value) => bridge.reply({ id: payload.id, ok: true, value }),
      (error: unknown) =>
        bridge.reply({
          id: payload.id,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
    );
});
