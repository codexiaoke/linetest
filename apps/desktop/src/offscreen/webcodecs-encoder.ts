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
import {
  AUDIO_MIX_SAMPLE_RATE,
  gainAmplitude,
  resolveAudioMix,
  scheduleClip,
} from '../renderer/features/preview/audio-schedule.js';
import { normalizeMixedAudio } from './audio-loudness.js';
import type { AudioMixClip, OffscreenControls } from './protocol.js';
import { ensureSurfaceHost } from './surface-host.js';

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

function isOpaque(canvas: HTMLCanvasElement): boolean {
  const drawing = canvas.getContext('2d');
  if (!drawing) throw new Error('离屏表面缺少读出画布');
  const pixels = drawing.getImageData(0, 0, canvas.width, canvas.height).data;
  for (let alpha = 3; alpha < pixels.length; alpha += 4) {
    if (pixels[alpha] !== 255) return false;
  }
  return true;
}

function applyGainEnvelopes(
  context: OfflineAudioContext,
  startNode: AudioNode,
  envelopes: readonly (readonly { time: number; value: number; ramp: boolean }[])[],
): AudioNode {
  let node = startNode;
  for (const points of envelopes) {
    if (!points.length) continue;
    const level = context.createGain();
    for (const { time, value, ramp } of points) {
      if (ramp) level.gain.linearRampToValueAtTime(value, time);
      else level.gain.setValueAtTime(value, time);
    }
    node.connect(level);
    node = level;
  }
  return node;
}

function connectScheduledClip(
  context: OfflineAudioContext,
  clip: AudioMixClip,
  buffer: AudioBuffer,
): void {
  const plan = scheduleClip(clip, 0, buffer.duration);
  if (!plan) return;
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
  node = applyGainEnvelopes(context, node, [...plan.gains, plan.duck]);
  if (plan.pan && typeof context.createStereoPanner === 'function') {
    const panner = context.createStereoPanner();
    panner.pan.setValueAtTime(plan.pan.from, plan.pan.start);
    if (plan.pan.to !== plan.pan.from) {
      panner.pan.linearRampToValueAtTime(plan.pan.to, plan.pan.end);
    }
    node.connect(panner);
    node = panner;
  }
  node.connect(context.destination);
  source.start(plan.start, plan.offset, plan.duration);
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
      ) {
        throw new Error('离屏音频源分块不完整');
      }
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
        connectScheduledClip(context, clip, buffer);
      }
      clips.length = 0;
      return context.startRendering();
    },
  };
}

function encodeBufferSliceBase64(buffer: ArrayBuffer, offset: number, length: number): string {
  const bytes = new Uint8Array(buffer, offset, length);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

async function setupEncoderSession(input: Parameters<OffscreenControls['encodeMp4WebCodecs']>[0]) {
  const { widthPx, heightPx, fpsNumerator, fpsDenominator, totalFrames } = input;
  const format = new Mp4OutputFormat();
  const frameRate = fpsNumerator / fpsDenominator;
  const quality = new Quality(input.compact ? 'medium' : 'high');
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
  return { target, output, canvas, drawing, video, audio };
}

/** 初始化 WebCodecs MP4 编码会话（含离屏 OfflineAudioContext 混音与分块输出）。 */
export async function startEncoding(input: Parameters<OffscreenControls['encodeMp4WebCodecs']>[0]) {
  const { fpsNumerator, fpsDenominator, totalFrames, targetLufs, duckGainDb } = input;
  const { target, output, canvas, drawing, video, audio } = await setupEncoderSession(input);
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
      if (frameIndex !== nextIndex || surface.frameIndex !== frameIndex) {
        throw new Error('编码帧序列不完整');
      }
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
      return encodeBufferSliceBase64(target.buffer, offset, length);
    },
  };
}
