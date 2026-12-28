import { ensureFilmFonts } from '../renderer/shared/media/film-fonts.js';
import { inspectActrigMotion } from '@linetest/scene-runtime';
import { measureHtmlLayout } from '@linetest/scene-runtime/browser';
import { detectComposition, loadCompositionModels } from './composition.js';
import {
  commitPreparedScene,
  disposeFrameCaptureResources,
  prepareSceneFrame,
  renderSceneHtml,
  renderSceneWithSurfaces,
} from './frame-capture.js';
import { decodeVideoFrame, inspectImage, loadVideoAsset } from './media-decode.js';
import {
  computePortraitMatte,
  disposePortraitMatteResources,
  loadPortraitMatteModel,
} from './portrait-matte.js';
import type { OffscreenControls } from './protocol.js';
import {
  disposeSurfaceResources,
  ensureSurfaceHost,
  loadCompiledScene,
  loadSurfaceAsset,
  renderSurfaceFrame,
} from './surface-host.js';
import { startEncoding } from './webcodecs-encoder.js';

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

let encoder: Awaited<ReturnType<typeof startEncoding>> | undefined;

function currentEncoder() {
  if (!encoder) throw new Error('离屏编码器尚未启动');
  return encoder;
}

window.addEventListener('beforeunload', () => {
  // 每次导出独占窗口，失败或取消销毁窗口时一起释放尚未混音的缓存和分块。
  encoder = undefined;
  disposePortraitMatteResources();
  disposeSurfaceResources();
  disposeFrameCaptureResources();
});

window.__linetestOffscreen = {
  async measureHtmlLayout(...args) {
    await ensureFilmFonts();
    return measureHtmlLayout(...args);
  },
  loadPortraitMatteModel,
  computePortraitMatte,
  loadCompositionModels,
  detectComposition,
  async renderSceneHtml(...args) {
    await ensureFilmFonts();
    return renderSceneHtml(...args);
  },
  loadCompiledScene,
  async prepareSceneFrame(...args) {
    await ensureFilmFonts();
    return prepareSceneFrame(...args);
  },
  commitPreparedScene,
  async renderSceneWithSurfaces(...args) {
    await ensureFilmFonts();
    return renderSceneWithSurfaces(...args);
  },
  inspectImage,
  loadSurfaceAsset,
  async renderSurfaceFrame(...args) {
    await ensureFilmFonts();
    return renderSurfaceFrame(...args);
  },
  async inspectActrigMotion(input) {
    return inspectActrigMotion(input);
  },
  async inspectTransitionSurface(surface, compiledSource) {
    await ensureFilmFonts();
    return ensureSurfaceHost().withRenderedFrame(surface, compiledSource, (canvas, fallback) => ({
      image: canvas.toDataURL('image/png'),
      fallback,
    }));
  },
  loadVideoAsset,
  decodeVideoFrame,
  async encodeMp4WebCodecs(input) {
    encoder = await startEncoding(input);
  },
  loadAudioSourceChunk: (...args) => currentEncoder().loadAudioSourceChunk(...args),
  addAudioClip: (...args) => currentEncoder().addAudioClip(...args),
  addVideoFrame: (...args) => currentEncoder().addVideoFrame(...args),
  async addSurfaceVideoFrame(...args) {
    await ensureFilmFonts();
    return currentEncoder().addSurfaceVideoFrame(...args);
  },
  finishMp4: () => currentEncoder().finishMp4(),
  readMp4Chunk: (...args) => currentEncoder().readMp4Chunk(...args),
};

// 绑定结构化克隆 IPC 调度器，避免主进程反复通过 executeJavaScript 注入巨型脚本字符串。
window.__linetestOffscreenBridge?.onCall((payload) => {
  const bridge = window.__linetestOffscreenBridge;
  if (!bridge) return;
  const fn: unknown = Reflect.get(window.__linetestOffscreen, payload.method);
  if (typeof fn !== 'function') {
    bridge.reply({ id: payload.id, ok: false, error: '未知离屏调用方法：' + payload.method });
    return;
  }
  Promise.resolve()
    .then(() => Reflect.apply(fn, window.__linetestOffscreen, payload.args))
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
