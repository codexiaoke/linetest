import {
  AudioBufferSource,
  BufferTarget,
  CanvasSource,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
  Mp4OutputFormat,
  Output,
  Quality,
} from 'mediabunny';
import { NARRATION_DUCKING } from '@linetest/contracts';
import type { OffscreenControls } from './protocol.js';

declare global {
  interface Window {
    __linetestOffscreen: OffscreenControls;
  }
}

const nextPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

async function renderSceneHtml(html: string, widthPx: number, heightPx: number) {
  const scene = document.getElementById('scene');
  if (!scene || innerWidth !== widthPx || innerHeight !== heightPx)
    throw new Error('离屏画布尺寸与成片视口不一致');
  scene.innerHTML = html;
  // SVG image 没有 decode 方法。预解码相同的内嵌资源，再给合成器两次提交机会。
  await Promise.all(
    [...scene.querySelectorAll('image')].map(async (element) => {
      const image = new Image();
      image.src = element.href.baseVal;
      await image.decode();
    }),
  );
  await Promise.all([...scene.querySelectorAll('img')].map((image) => image.decode()));
  scene.getBoundingClientRect();
  await document.fonts.ready;
  await nextPaint();
  await nextPaint();
}

async function startEncoding(input: Parameters<OffscreenControls['encodeMp4WebCodecs']>[0]) {
  const { widthPx, heightPx, fpsNumerator, fpsDenominator, totalFrames } = input;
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
  const video = new CanvasSource(canvas, { codec, quality });
  output.addVideoTrack(video, { frameRate });
  const audio = input.hasAudio ? await createAudioMix(totalFrames / frameRate, format) : undefined;
  if (audio) output.addAudioTrack(audio.track);
  await output.start();

  // 只保留当前已合成画布。绝对帧号决定时间戳，静止帧也必须逐一交给编码器。
  let nextIndex = 0;
  const seconds = (index: number) => (index * fpsDenominator) / fpsNumerator;
  return {
    async addVideoFrame(frameIndex: number, pngBase64?: string) {
      if (frameIndex !== nextIndex || (frameIndex === 0 && !pngBase64))
        throw new Error('编码帧序列不完整');
      if (pngBase64) {
        const image = new Image();
        image.src = 'data:image/png;base64,' + pngBase64;
        await image.decode();
        drawing.drawImage(image, 0, 0);
      }
      await video.add(seconds(frameIndex), seconds(frameIndex + 1) - seconds(frameIndex));
      nextIndex++;
    },
    async addAudioClip(...args: Parameters<OffscreenControls['addAudioClip']>) {
      if (!audio) throw new Error('此导出没有音轨');
      await audio.add(...args);
    },
    async finishMp4() {
      if (nextIndex !== totalFrames) throw new Error('成片帧数不完整');
      video.close();
      if (audio) {
        await audio.track.add(await audio.context.startRendering());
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
  const sampleRate = 48_000;
  const codec = await getFirstEncodableAudioCodec(format.getSupportedAudioCodecs(), {
    numberOfChannels: 2,
    sampleRate,
  });
  if (!codec) throw new Error('此环境没有可用的 MP4 音频编码器');
  const context = new OfflineAudioContext(2, Math.ceil(durationSeconds * sampleRate), sampleRate);
  const track = new AudioBufferSource({ codec, quality: new Quality('high') });
  return {
    context,
    track,
    async add(...[clip, bytesBase64]: Parameters<OffscreenControls['addAudioClip']>) {
      const bytes = Uint8Array.from(atob(bytesBase64), (c) => c.charCodeAt(0));
      const source = context.createBufferSource();
      source.buffer = await context.decodeAudioData(bytes.buffer);
      let node: AudioNode = source;
      for (const gain of clip.gains) {
        const level = context.createGain();
        level.gain.setValueAtTime(10 ** (gain.gainDb / 20), clip.startSeconds + gain.startSeconds);
        level.gain.setValueAtTime(1, clip.startSeconds + gain.endSeconds);
        node.connect(level);
        node = level;
      }
      if (clip.duckWindows?.length) {
        const level = context.createGain();
        const floor = 10 ** (NARRATION_DUCKING.gainDb / 20);
        for (const { startSeconds, endSeconds } of clip.duckWindows) {
          level.gain.setValueAtTime(1, startSeconds);
          level.gain.linearRampToValueAtTime(
            floor,
            Math.min(startSeconds + NARRATION_DUCKING.attackSeconds, endSeconds),
          );
          level.gain.setValueAtTime(floor, endSeconds);
          level.gain.linearRampToValueAtTime(1, endSeconds + NARRATION_DUCKING.releaseSeconds);
        }
        node.connect(level);
        node = level;
      }
      node.connect(context.destination);
      source.start(
        clip.startSeconds,
        clip.sourceStartSeconds,
        Math.min(clip.sourceDurationSeconds, clip.durationSeconds),
      );
    },
  };
}

let encoder: Awaited<ReturnType<typeof startEncoding>> | undefined;
function currentEncoder() {
  if (!encoder) throw new Error('离屏编码器尚未启动');
  return encoder;
}

window.__linetestOffscreen = {
  renderSceneHtml,
  async encodeMp4WebCodecs(input) {
    encoder = await startEncoding(input);
  },
  addAudioClip: (...args) => currentEncoder().addAudioClip(...args),
  addVideoFrame: (...args) => currentEncoder().addVideoFrame(...args),
  finishMp4: () => currentEncoder().finishMp4(),
  readMp4Chunk: (...args) => currentEncoder().readMp4Chunk(...args),
};
