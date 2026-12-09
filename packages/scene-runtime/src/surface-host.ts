import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { RationalFps, WorkVisualTheme } from '@linetest/contracts';
import { compileCustomSceneModule, type CompiledCustomSceneModule } from './custom-scene.js';
import type { FrameSurface } from './frame-types.js';
import {
  createDeterministicRng,
  MOTION_TOOLKIT,
  type DeterministicRng,
  type MotionToolkit,
} from './motion-toolkit.js';
import {
  drawVectorIconCanvas,
  VECTOR_ICON_NAMES,
  type VectorIconCanvasOptions,
  type VectorIconName,
} from './vector-icons.js';

/** 宿主提供的安全本地素材字节读取接口，严禁绕过作品清单访问外部网络。 */
export interface SurfaceAssetLoader {
  readBytes(assetId: string): Promise<{ readonly mimeType: string; readonly bytes: Uint8Array }>;
}

/** 注入给自定义 Canvas 2D / Three.js 脚本的受控素材加载器。 */
export interface SurfaceSceneAssets {
  /** 读取作品内已登记的图片素材并解码为 ImageBitmap，可用于 Canvas 2D 或纹理。 */
  loadImage(assetId: string): Promise<ImageBitmap>;
  /** 读取作品内已登记的图片素材并包装为 SRGB 色彩空间的 Three.js 纹理，销毁时自动回收。 */
  loadTexture(assetId: string): Promise<THREE.Texture>;
  /** 读取作品内已登记的 .glb / .gltf 本地二进制模型并解析为 GLTF 对象。 */
  loadGltf(assetId: string): Promise<GLTF>;
}

/** 注入给 Three.js 自定义画面的常用 MIT 扩展集合。 */
export interface ThreeAddons {
  readonly GLTFLoader: typeof GLTFLoader;
  readonly RoundedBoxGeometry: typeof RoundedBoxGeometry;
  readonly EffectComposer: typeof EffectComposer;
  readonly RenderPass: typeof RenderPass;
  readonly UnrealBloomPass: typeof UnrealBloomPass;
  readonly OutputPass: typeof OutputPass;
}

/** 便捷创建带可选泛光（Bloom）的后处理管线配置。 */
export interface ComposerOptions {
  readonly bloom?: {
    readonly strength?: number;
    readonly radius?: number;
    readonly threshold?: number;
  };
}

/** 传入 Canvas 2D 自定义画面 `setup(env)` 的只读环境对象。 */
export interface Canvas2DSetupEnv {
  readonly width: number;
  readonly height: number;
  readonly fps: Readonly<RationalFps>;
  readonly totalFrames: number;
  readonly theme: Readonly<WorkVisualTheme>;
  readonly props: Readonly<Record<string, unknown>>;
  readonly motion: MotionToolkit;
  readonly rand: DeterministicRng;
  readonly assets: SurfaceSceneAssets;
  /** 内置 48 枚线性矢量图标名称列表。 */
  readonly icons: readonly VectorIconName[];
}

/** 传入 Canvas 2D 自定义画面 `renderFrame(ctx, state)` 的逐帧上下文。 */
export interface Canvas2DFrameContext {
  readonly ctx2d: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  readonly clear: (fillColor?: string) => void;
  /** 在指定坐标与尺寸绘制内置 48 枚线性矢量图标，自动隔离画布状态。 */
  readonly drawIcon: (
    name: VectorIconName | (string & {}),
    x: number,
    y: number,
    size: number,
    options?: VectorIconCanvasOptions,
  ) => void;
  /** 内置 48 枚线性矢量图标名称列表。 */
  readonly icons: readonly VectorIconName[];
  readonly frameIndex: number;
  readonly localFrame: number;
  readonly totalFrames: number;
  readonly progress: number;
  readonly timeSec: number;
  readonly width: number;
  readonly height: number;
  readonly fps: Readonly<RationalFps>;
  readonly theme: Readonly<WorkVisualTheme>;
  readonly props: Readonly<Record<string, unknown>>;
  readonly motion: MotionToolkit;
  readonly rand: DeterministicRng;
  readonly assets: SurfaceSceneAssets;
}

/** 传入 Three.js 自定义画面 `setup(env)` 的只读环境对象。 */
export interface ThreeSetupEnv {
  readonly THREE: typeof THREE;
  readonly addons: ThreeAddons;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly createComposer: (
    scene?: THREE.Scene,
    camera?: THREE.Camera,
    options?: ComposerOptions,
  ) => EffectComposer;
  readonly width: number;
  readonly height: number;
  readonly fps: Readonly<RationalFps>;
  readonly totalFrames: number;
  readonly theme: Readonly<WorkVisualTheme>;
  readonly props: Readonly<Record<string, unknown>>;
  readonly motion: MotionToolkit;
  readonly rand: DeterministicRng;
  readonly assets: SurfaceSceneAssets;
}

/** 传入 Three.js 自定义画面 `renderFrame(ctx, state)` 的逐帧上下文。 */
export interface ThreeFrameContext {
  readonly THREE: typeof THREE;
  readonly addons: ThreeAddons;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly render: (scene?: THREE.Scene, camera?: THREE.Camera) => void;
  readonly frameIndex: number;
  readonly localFrame: number;
  readonly totalFrames: number;
  readonly progress: number;
  readonly timeSec: number;
  readonly width: number;
  readonly height: number;
  readonly fps: Readonly<RationalFps>;
  readonly theme: Readonly<WorkVisualTheme>;
  readonly props: Readonly<Record<string, unknown>>;
  readonly motion: MotionToolkit;
  readonly rand: DeterministicRng;
  readonly assets: SurfaceSceneAssets;
}

/** 单次表面光栅化选项：导出默认无损 PNG 全分辨率，实时播放可降采样为 WebP。 */
export interface SurfaceRenderOptions {
  readonly format?: 'png' | 'webp';
  readonly quality?: number;
  readonly resolutionScale?: number;
}

const THREE_ADDONS: ThreeAddons = Object.freeze({
  GLTFLoader,
  RoundedBoxGeometry,
  EffectComposer,
  RenderPass,
  UnrealBloomPass,
  OutputPass,
});

interface TrackedResources {
  readonly bitmaps: Set<ImageBitmap>;
  readonly textures: Set<THREE.Texture>;
  readonly composers: Set<EffectComposer>;
}

interface MountedSurface {
  readonly key: string;
  readonly runtime: 'canvas2d' | 'three';
  readonly mod: CompiledCustomSceneModule;
  readonly state: unknown;
  readonly resources: TrackedResources;
  readonly scene?: THREE.Scene;
  readonly camera?: THREE.PerspectiveCamera;
  readonly assets: SurfaceSceneAssets;
}

function disposeMaterial(material: THREE.Material) {
  const record = material as unknown as Record<string, unknown>;
  for (const value of Object.values(record)) {
    if (value instanceof THREE.Texture) value.dispose();
  }
  material.dispose();
}

function disposeThreeScene(scene: THREE.Scene) {
  scene.traverse((obj) => {
    const mesh = obj as {
      geometry?: THREE.BufferGeometry;
      material?: THREE.Material | THREE.Material[];
    };
    if (mesh.geometry && typeof mesh.geometry.dispose === 'function') mesh.geometry.dispose();
    if (Array.isArray(mesh.material)) {
      for (const m of mesh.material) disposeMaterial(m);
    } else if (mesh.material && typeof mesh.material.dispose === 'function') {
      disposeMaterial(mesh.material);
    }
  });
  scene.clear();
}

function createCanvasBacking(width: number, height: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/**
 * 浏览器端统一的可编程画面宿主（同时服务预览窗与离屏导出页）：
 * - 复用单个 Canvas 2D 与单个 WebGL2 (Three.js) 上下文，彻底避免 Chromium WebGL 上下文耗尽；
 * - 按片段参数缓存 setup() 状态，跳帧与连续导出均走确定性纯帧 renderFrame(ctx, state)；
 * - 卸载或淘汰时自动执行用户 dispose() 并深度释放几何体、材质、纹理与后处理显存。
 */
export class SurfaceHost {
  private readonly instances = new Map<string, MountedSurface>();
  private readonly maxInstances = 8;
  private canvas2dBacking: OffscreenCanvas | HTMLCanvasElement | undefined;
  private canvas2dCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | undefined;
  private webglBacking: OffscreenCanvas | HTMLCanvasElement | undefined;
  private webglRenderer: THREE.WebGLRenderer | undefined;
  private readoutCanvas: HTMLCanvasElement | undefined;
  private readoutCtx: CanvasRenderingContext2D | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(private readonly assetLoader?: SurfaceAssetLoader) {}

  /** 串行渲染单帧并生成图片，供预览和需要 DOM 合成的离屏逐帧渲染使用。 */
  renderFrame(
    surface: FrameSurface,
    compiledSource: string,
    options: SurfaceRenderOptions = {},
  ): Promise<string> {
    return this.withRenderedFrame(
      surface,
      compiledSource,
      (canvas) =>
        options.format === 'webp'
          ? canvas.toDataURL('image/webp', options.quality ?? 0.92)
          : canvas.toDataURL('image/png'),
      options.resolutionScale,
    );
  }

  /** 在渲染队列内消费同一张读出画布。回调应在完成前取走像素，不能保留画布供后续使用。 */
  withRenderedFrame<T>(
    surface: FrameSurface,
    compiledSource: string,
    consume: (canvas: HTMLCanvasElement) => T | Promise<T>,
    resolutionScale = 1,
  ): Promise<T> {
    const task = this.queue.then(async () => {
      const canvas = await this.renderFrameInternal(surface, compiledSource, resolutionScale);
      return consume(canvas);
    });
    // 吞掉前序错误以免阻塞后续帧的渲染队列，当前调用方仍获得原始拒绝。
    this.queue = task.catch(() => undefined);
    return task;
  }

  private ensureReadout(
    width: number,
    height: number,
  ): {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
  } {
    if (!this.readoutCanvas || !this.readoutCtx) {
      if (typeof document === 'undefined') throw new Error('当前环境缺少浏览器 Canvas 支持');
      this.readoutCanvas = document.createElement('canvas');
      const ctx = this.readoutCanvas.getContext('2d');
      if (!ctx) throw new Error('无法创建表面读出画布');
      this.readoutCtx = ctx;
    }
    if (this.readoutCanvas.width !== width || this.readoutCanvas.height !== height) {
      this.readoutCanvas.width = width;
      this.readoutCanvas.height = height;
    }
    return { canvas: this.readoutCanvas, ctx: this.readoutCtx };
  }

  private ensureCanvas2D(
    width: number,
    height: number,
  ): {
    backing: OffscreenCanvas | HTMLCanvasElement;
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  } {
    if (!this.canvas2dBacking || !this.canvas2dCtx) {
      this.canvas2dBacking = createCanvasBacking(width, height);
      const ctx = this.canvas2dBacking.getContext('2d') as
        CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
      if (!ctx) throw new Error('无法创建 Canvas 2D 渲染上下文');
      this.canvas2dCtx = ctx;
    }
    if (this.canvas2dBacking.width !== width || this.canvas2dBacking.height !== height) {
      this.canvas2dBacking.width = width;
      this.canvas2dBacking.height = height;
    }
    return { backing: this.canvas2dBacking, ctx: this.canvas2dCtx };
  }

  private ensureWebGL(
    width: number,
    height: number,
  ): {
    backing: OffscreenCanvas | HTMLCanvasElement;
    renderer: THREE.WebGLRenderer;
  } {
    if (!this.webglRenderer || !this.webglBacking) {
      this.webglBacking = createCanvasBacking(width, height);
      const renderer = new THREE.WebGLRenderer({
        canvas: this.webglBacking as HTMLCanvasElement,
        antialias: true,
        alpha: true,
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance',
      });
      renderer.setPixelRatio(1);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.0;
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.setSize(width, height, false);
      this.webglRenderer = renderer;
    } else if (this.webglBacking.width !== width || this.webglBacking.height !== height) {
      this.webglRenderer.setSize(width, height, false);
    }
    return { backing: this.webglBacking, renderer: this.webglRenderer };
  }

  private createSceneAssets(resources: TrackedResources): SurfaceSceneAssets {
    const loader = this.assetLoader;
    const read = async (assetId: string) => {
      if (!loader) throw new Error('当前渲染宿主未接入本地素材读取器：' + assetId);
      return loader.readBytes(assetId);
    };
    const loadImage = async (assetId: string): Promise<ImageBitmap> => {
      const { mimeType, bytes } = await read(assetId);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy], { type: mimeType });
      const bitmap = await createImageBitmap(blob);
      resources.bitmaps.add(bitmap);
      return bitmap;
    };
    return Object.freeze({
      loadImage,
      async loadTexture(assetId: string): Promise<THREE.Texture> {
        const bitmap = await loadImage(assetId);
        const texture = new THREE.Texture(bitmap);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.needsUpdate = true;
        resources.textures.add(texture);
        return texture;
      },
      async loadGltf(assetId: string): Promise<GLTF> {
        const { bytes } = await read(assetId);
        const gltfLoader = new GLTFLoader();
        const arrayBuffer = bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ) as ArrayBuffer;
        return gltfLoader.parseAsync(arrayBuffer, '');
      },
    });
  }

  private instanceKey(surface: FrameSurface, compiledSource: string): string {
    return [
      surface.clipId,
      surface.runtime,
      surface.path,
      `${surface.width}x${surface.height}`,
      JSON.stringify(surface.theme),
      JSON.stringify(surface.props),
      compiledSource,
    ].join('\0');
  }

  private disposeInstance(entry: MountedSurface) {
    try {
      entry.mod.dispose?.(entry.state);
    } catch {
      // 用户清理异常不阻断宿主显存回收。
    }
    for (const composer of entry.resources.composers) {
      try {
        composer.dispose();
      } catch {
        // 忽略重复释放。
      }
    }
    entry.resources.composers.clear();
    if (entry.scene) disposeThreeScene(entry.scene);
    for (const texture of entry.resources.textures) texture.dispose();
    entry.resources.textures.clear();
    for (const bitmap of entry.resources.bitmaps) bitmap.close();
    entry.resources.bitmaps.clear();
  }

  private evictIfNeeded() {
    while (this.instances.size >= this.maxInstances) {
      const oldest = this.instances.entries().next();
      if (oldest.done) break;
      this.instances.delete(oldest.value[0]);
      this.disposeInstance(oldest.value[1]);
    }
  }

  private async getOrMount(
    surface: FrameSurface,
    compiledSource: string,
    renderW: number,
    renderH: number,
    renderer?: THREE.WebGLRenderer,
  ): Promise<MountedSurface> {
    const key = this.instanceKey(surface, compiledSource);
    const existing = this.instances.get(key);
    if (existing) {
      // 刷新 LRU 顺序，并就地同步后处理管线尺寸，避免播放/暂停切换分辨率时重建整个 3D 场景。
      this.instances.delete(key);
      this.instances.set(key, existing);
      for (const composer of existing.resources.composers) {
        composer.setSize(renderW, renderH);
      }
      return existing;
    }

    // 同一 clip 的旧参数版本立即淘汰释放，避免编辑调参时显存累积。
    for (const [entryKey, entry] of this.instances) {
      if (entryKey.startsWith(surface.clipId + '\0')) {
        this.instances.delete(entryKey);
        this.disposeInstance(entry);
      }
    }
    this.evictIfNeeded();

    const mod = compileCustomSceneModule(compiledSource, surface.runtime);
    const resources: TrackedResources = {
      bitmaps: new Set(),
      textures: new Set(),
      composers: new Set(),
    };
    const assets = this.createSceneAssets(resources);
    const fps = Object.freeze({ ...surface.fps });
    const theme = Object.freeze({ ...surface.theme });
    const props = Object.freeze({ ...surface.props });
    const setupRand = createDeterministicRng(`setup:${surface.clipId}:${surface.path}`);

    if (surface.runtime === 'canvas2d') {
      const env: Canvas2DSetupEnv = Object.freeze({
        width: surface.width,
        height: surface.height,
        fps,
        totalFrames: surface.totalFrames,
        theme,
        props,
        motion: MOTION_TOOLKIT,
        rand: setupRand,
        assets,
        icons: VECTOR_ICON_NAMES,
      });
      const state = mod.setup ? await mod.setup(env) : undefined;
      const mounted: MountedSurface = {
        key,
        runtime: 'canvas2d',
        mod,
        state,
        resources,
        assets,
      };
      this.instances.set(key, mounted);
      return mounted;
    }

    if (!renderer) throw new Error('Three.js 渲染器尚未初始化');
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, surface.width / surface.height, 0.1, 1000);
    camera.position.set(0, 0, 5);

    const createComposer = (
      targetScene: THREE.Scene = scene,
      targetCamera: THREE.Camera = camera,
      options: ComposerOptions = {},
    ): EffectComposer => {
      const composer = new EffectComposer(renderer);
      composer.setSize(renderW, renderH);
      composer.addPass(new RenderPass(targetScene, targetCamera));
      if (options.bloom) {
        composer.addPass(
          new UnrealBloomPass(
            new THREE.Vector2(renderW, renderH),
            options.bloom.strength ?? 0.65,
            options.bloom.radius ?? 0.45,
            options.bloom.threshold ?? 0.2,
          ),
        );
      }
      composer.addPass(new OutputPass());
      resources.composers.add(composer);
      return composer;
    };

    const env: ThreeSetupEnv = Object.freeze({
      THREE,
      addons: THREE_ADDONS,
      scene,
      camera,
      renderer,
      createComposer,
      width: surface.width,
      height: surface.height,
      fps,
      totalFrames: surface.totalFrames,
      theme,
      props,
      motion: MOTION_TOOLKIT,
      rand: setupRand,
      assets,
    });
    const state = mod.setup ? await mod.setup(env) : undefined;
    const mounted: MountedSurface = {
      key,
      runtime: 'three',
      mod,
      state,
      resources,
      scene,
      camera,
      assets,
    };
    this.instances.set(key, mounted);
    return mounted;
  }

  private async renderFrameInternal(
    surface: FrameSurface,
    compiledSource: string,
    resolutionScale: number,
  ): Promise<HTMLCanvasElement> {
    if (this.disposed) throw new Error('SurfaceHost 已被销毁');
    const scale = Math.max(0.25, Math.min(1, resolutionScale));
    const renderW = Math.max(1, Math.round(surface.width * scale));
    const renderH = Math.max(1, Math.round(surface.height * scale));
    const fps = Object.freeze({ ...surface.fps });
    const theme = Object.freeze({ ...surface.theme });
    const props = Object.freeze({ ...surface.props });
    const frameRand = createDeterministicRng(`frame:${surface.clipId}:${surface.localFrame}`);

    let backing: OffscreenCanvas | HTMLCanvasElement;

    if (surface.runtime === 'canvas2d') {
      const { backing: c2d, ctx } = this.ensureCanvas2D(renderW, renderH);
      backing = c2d;
      const mounted = await this.getOrMount(surface, compiledSource, renderW, renderH);
      // 始终以逻辑尺寸（如 1920x1080）坐标系提供给脚本，预览降采样完全透明。
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.clearRect(0, 0, surface.width, surface.height);
      const clear = (fillColor?: string) => {
        ctx.save();
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        ctx.clearRect(0, 0, surface.width, surface.height);
        if (fillColor) {
          ctx.fillStyle = fillColor;
          ctx.fillRect(0, 0, surface.width, surface.height);
        }
        ctx.restore();
      };
      const drawIcon = (
        name: VectorIconName | (string & {}),
        x: number,
        y: number,
        size: number,
        options?: VectorIconCanvasOptions,
      ) => drawVectorIconCanvas(ctx, name, x, y, size, options);
      const frameCtx: Canvas2DFrameContext = Object.freeze({
        ctx2d: ctx,
        clear,
        drawIcon,
        icons: VECTOR_ICON_NAMES,
        frameIndex: surface.frameIndex,
        localFrame: surface.localFrame,
        totalFrames: surface.totalFrames,
        progress: surface.progress,
        timeSec: surface.timeSec,
        width: surface.width,
        height: surface.height,
        fps,
        theme,
        props,
        motion: MOTION_TOOLKIT,
        rand: frameRand,
        assets: mounted.assets,
      });
      await mounted.mod.renderFrame(frameCtx, mounted.state);
    } else {
      const { backing: glCanvas, renderer } = this.ensureWebGL(renderW, renderH);
      backing = glCanvas;
      const mounted = await this.getOrMount(surface, compiledSource, renderW, renderH, renderer);
      const scene = mounted.scene;
      const camera = mounted.camera;
      if (!scene || !camera) throw new Error('Three.js 场景或相机未初始化');
      camera.aspect = surface.width / surface.height;
      camera.updateProjectionMatrix();

      renderer.setRenderTarget(null);
      renderer.setViewport(0, 0, renderW, renderH);
      renderer.setScissorTest(false);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, true, true);

      let explicitRenderCalled = false;
      const render = (targetScene: THREE.Scene = scene, targetCamera: THREE.Camera = camera) => {
        explicitRenderCalled = true;
        renderer.setRenderTarget(null);
        renderer.render(targetScene, targetCamera);
      };
      const frameCtx: ThreeFrameContext = Object.freeze({
        THREE,
        addons: THREE_ADDONS,
        scene,
        camera,
        renderer,
        render,
        frameIndex: surface.frameIndex,
        localFrame: surface.localFrame,
        totalFrames: surface.totalFrames,
        progress: surface.progress,
        timeSec: surface.timeSec,
        width: surface.width,
        height: surface.height,
        fps,
        theme,
        props,
        motion: MOTION_TOOLKIT,
        rand: frameRand,
        assets: mounted.assets,
      });
      await mounted.mod.renderFrame(frameCtx, mounted.state);
      if (!explicitRenderCalled && mounted.resources.composers.size === 0) {
        renderer.setRenderTarget(null);
        renderer.render(scene, camera);
      }
      const gl = renderer.getContext();
      // 无论 PNG 导出还是 WebP 实时预览都等待 GPU 管线冲刷完成，防止 Metal/ANGLE 读出未绘制完的闪烁帧。
      gl.finish();
    }

    const { canvas: readout, ctx: readoutCtx } = this.ensureReadout(renderW, renderH);
    readoutCtx.clearRect(0, 0, renderW, renderH);
    readoutCtx.drawImage(backing as CanvasImageSource, 0, 0, renderW, renderH);
    return readout;
  }

  /** 释放全部已挂载的自定义画面实例与共享 WebGL 上下文，防止切换作品或导出结束时泄漏显存。 */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.instances.values()) this.disposeInstance(entry);
    this.instances.clear();
    if (this.webglRenderer) {
      this.webglRenderer.dispose();
      this.webglRenderer = undefined;
    }
    this.webglBacking = undefined;
    this.canvas2dBacking = undefined;
    this.canvas2dCtx = undefined;
    this.readoutCanvas = undefined;
    this.readoutCtx = undefined;
  }
}
