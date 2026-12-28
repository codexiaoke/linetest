import { ActorLayer } from './actor-layer.js';
import { FILM_FONT_STACKS, filmTheme } from '@linetest/contracts';
import * as THREE from 'three';
import type { FrameSurface } from '../core/frame-types.js';
import { drawVectorIconCanvas, VECTOR_ICON_NAMES } from '../core/vector-icons.js';
import { heldSurface } from './held-surface.js';
import { createDeterministicRng, MOTION_TOOLKIT } from '../motion/motion-toolkit.js';
import { compileCustomSceneModule } from './custom-scene.js';
import {
  buildCommonFrameFields,
  createCanvasBacking,
  createSharedWebGLRenderer,
  createSurfaceSceneAssets,
  disposeMountedSurface,
  makeComposerFactory,
  THREE_ADDONS,
  type FrozenFrameMeta,
} from './surface-assets.js';
import type {
  Canvas2DFrameContext,
  Canvas2DSetupEnv,
  DrawIconArgs,
  MountedSurface,
  SurfaceAssetLoader,
  SurfaceRenderOptions,
  ThreeFrameContext,
  ThreeSetupEnv,
  TrackedResources,
} from './surface-types.js';

export type {
  Canvas2DFrameContext,
  Canvas2DSetupEnv,
  ComposerOptions,
  SurfaceAssetLoader,
  SurfaceRenderOptions,
  SurfaceSceneAssets,
  ThreeAddons,
  ThreeFrameContext,
  ThreeSetupEnv,
} from './surface-types.js';

interface MountSpec {
  readonly surface: FrameSurface;
  readonly compiledSource: string;
  readonly renderW: number;
  readonly renderH: number;
  readonly renderer?: THREE.WebGLRenderer;
}

/**
 * 浏览器端统一的可编程画面宿主（同时服务预览窗与离屏导出页）：
 * - 复用单个 Canvas 2D 与单个 WebGL2 (Three.js) 上下文，彻底避免 Chromium WebGL 上下文耗尽；
 * - 按片段参数缓存 setup() 状态，跳帧与连续导出均走确定性纯帧 renderFrame(ctx, state)；
 * - 卸载或淘汰时自动执行用户 dispose() 并深度释放几何体、材质、纹理与后处理显存。
 */
export class SurfaceHost {
  private readonly instances = new Map<string, MountedSurface>();
  private readonly actors = new ActorLayer();
  private readonly maxInstances = 8;
  private canvas2dBacking: OffscreenCanvas | HTMLCanvasElement | undefined;
  private canvas2dCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | undefined;
  private webglBacking: OffscreenCanvas | HTMLCanvasElement | undefined;
  private webglRenderer: THREE.WebGLRenderer | undefined;
  private readoutCanvas: HTMLCanvasElement | undefined;
  private readoutCtx: CanvasRenderingContext2D | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  // 只有制卡时注入带动作检查的工具集。setup 和逐帧函数必须共享同一实例。
  constructor(
    private readonly assetLoader?: SurfaceAssetLoader,
    private readonly motion = MOTION_TOOLKIT,
  ) {}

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
    consume: (canvas: HTMLCanvasElement, transitionFallback: boolean) => T | Promise<T>,
    resolutionScale = 1,
  ): Promise<T> {
    const task = this.queue.then(async () => {
      const render = (frame: FrameSurface) =>
        this.renderFrameInternal(frame, compiledSource, resolutionScale);
      let canvas: HTMLCanvasElement;
      try {
        canvas = await render(surface);
      } catch (error) {
        if (surface.localFrame < surface.totalFrames) throw error;
        // 只重算越界的前镜。读出或编码失败不能触发重试。
        return consume(await render(heldSurface(surface)), true);
      }
      return consume(canvas, false);
    });
    // 吞掉前序错误以免阻塞后续帧的渲染队列，当前调用方仍获得原始拒绝。
    this.queue = task.catch(() => undefined);
    return task;
  }

  private ensureReadout(
    width: number,
    height: number,
  ): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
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
  ): { backing: OffscreenCanvas | HTMLCanvasElement; renderer: THREE.WebGLRenderer } {
    if (!this.webglRenderer || !this.webglBacking) {
      this.webglBacking = createCanvasBacking(width, height);
      this.webglRenderer = createSharedWebGLRenderer(this.webglBacking, width, height);
    } else if (this.webglBacking.width !== width || this.webglBacking.height !== height) {
      this.webglRenderer.setSize(width, height, false);
    }
    return { backing: this.webglBacking, renderer: this.webglRenderer };
  }

  // setup 可按帧率和原时长预计算，播放头越过出点不应重建，裁剪或改帧率后必须重建。
  private instanceKey(surface: FrameSurface, compiledSource: string): string {
    return [
      surface.clipId,
      surface.runtime,
      surface.path,
      `${surface.totalFrames}@${surface.fps.numerator}/${surface.fps.denominator}`,
      `${surface.width}x${surface.height}`,
      JSON.stringify(surface.theme),
      JSON.stringify(surface.props),
      compiledSource,
    ].join('\0');
  }

  private evictIfNeeded(): void {
    while (this.instances.size >= this.maxInstances) {
      const oldest = this.instances.entries().next();
      if (oldest.done) break;
      this.instances.delete(oldest.value[0]);
      disposeMountedSurface(oldest.value[1]);
    }
  }

  private async mountNewSurface(key: string, spec: MountSpec): Promise<MountedSurface> {
    const { surface, compiledSource, renderW, renderH, renderer } = spec;
    const mod = compileCustomSceneModule(compiledSource, surface.runtime);
    const resources: TrackedResources = {
      bitmaps: new Set(),
      textures: new Set(),
      composers: new Set(),
    };
    const assets = createSurfaceSceneAssets(this.assetLoader, resources);
    const shared = {
      width: surface.width,
      height: surface.height,
      fps: Object.freeze({ ...surface.fps }),
      totalFrames: surface.totalFrames,
      fonts: FILM_FONT_STACKS,
      theme: filmTheme(surface.theme),
      props: Object.freeze({ ...surface.props }),
      motion: this.motion,
      rand: createDeterministicRng(`setup:${surface.clipId}:${surface.path}`),
      assets,
    };
    if (surface.runtime === 'canvas2d') {
      const env: Canvas2DSetupEnv = Object.freeze({ ...shared, icons: VECTOR_ICON_NAMES });
      const state = await mod.setup?.(env);
      return { key, runtime: 'canvas2d', mod, state, resources, assets };
    }
    if (!renderer) throw new Error('Three.js 渲染器尚未初始化');
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, surface.width / surface.height, 0.1, 1000);
    camera.position.set(0, 0, 5);
    const createComposer = makeComposerFactory({
      renderer,
      defaultScene: scene,
      defaultCamera: camera,
      renderW,
      renderH,
      resources,
    });
    const env: ThreeSetupEnv = Object.freeze({
      THREE,
      addons: THREE_ADDONS,
      scene,
      camera,
      renderer,
      createComposer,
      ...shared,
    });
    const state = await mod.setup?.(env);
    return { key, runtime: 'three', mod, state, resources, scene, camera, assets };
  }

  private async getOrMount(spec: MountSpec): Promise<MountedSurface> {
    const key = this.instanceKey(spec.surface, spec.compiledSource);
    const existing = this.instances.get(key);
    if (existing) {
      // 刷新 LRU 顺序，并就地同步后处理管线尺寸，避免播放/暂停切换分辨率时重建整个 3D 场景。
      this.instances.delete(key);
      this.instances.set(key, existing);
      for (const composer of existing.resources.composers) {
        composer.setSize(spec.renderW, spec.renderH);
      }
      return existing;
    }
    // 同一 clip 的旧参数版本立即淘汰释放，避免编辑调参时显存累积。
    for (const [entryKey, entry] of this.instances) {
      if (entryKey.startsWith(spec.surface.clipId + '\0')) {
        this.instances.delete(entryKey);
        disposeMountedSurface(entry);
      }
    }
    this.evictIfNeeded();
    const mounted = await this.mountNewSurface(key, spec);
    this.instances.set(key, mounted);
    return mounted;
  }

  private async renderCanvas2DFrame(
    spec: MountSpec & { readonly scale: number },
    meta: FrozenFrameMeta,
  ): Promise<OffscreenCanvas | HTMLCanvasElement> {
    const { surface, renderW, renderH, scale } = spec;
    const { backing, ctx } = this.ensureCanvas2D(renderW, renderH);
    const mounted = await this.getOrMount(spec);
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
    const drawIcon = (...args: DrawIconArgs) => drawVectorIconCanvas(ctx, ...args);
    const frameCtx: Canvas2DFrameContext = Object.freeze({
      ctx2d: ctx,
      clear,
      drawIcon,
      drawActors: this.actors.composite(ctx, surface),
      icons: VECTOR_ICON_NAMES,
      ...buildCommonFrameFields(surface, meta, mounted.assets, this.motion),
    });
    await mounted.mod.renderFrame(frameCtx, mounted.state);
    return backing;
  }

  private async renderThreeFrame(
    spec: MountSpec,
    meta: FrozenFrameMeta,
  ): Promise<OffscreenCanvas | HTMLCanvasElement> {
    const { surface, renderW, renderH } = spec;
    const { backing, renderer } = this.ensureWebGL(renderW, renderH);
    const mounted = await this.getOrMount({ ...spec, renderer });
    const { scene, camera } = mounted;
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
      ...buildCommonFrameFields(surface, meta, mounted.assets),
    });
    await mounted.mod.renderFrame(frameCtx, mounted.state);
    if (!explicitRenderCalled && mounted.resources.composers.size === 0) {
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
    }
    // 无论 PNG 导出还是 WebP 实时预览都等待 GPU 管线冲刷完成，防止 Metal/ANGLE 读出未绘制完的闪烁帧。
    renderer.getContext().finish();
    return backing;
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
    const meta: FrozenFrameMeta = {
      fps: Object.freeze({ ...surface.fps }),
      theme: filmTheme(surface.theme),
      props: Object.freeze({ ...surface.props }),
      frameRand: createDeterministicRng(`frame:${surface.clipId}:${surface.localFrame}`),
    };
    const spec: MountSpec = { surface, compiledSource, renderW, renderH };
    const backing =
      surface.runtime === 'canvas2d'
        ? await this.renderCanvas2DFrame({ ...spec, scale }, meta)
        : await this.renderThreeFrame(spec, meta);
    const { canvas: readout, ctx: readoutCtx } = this.ensureReadout(renderW, renderH);
    readoutCtx.clearRect(0, 0, renderW, renderH);
    readoutCtx.drawImage(backing as CanvasImageSource, 0, 0, renderW, renderH);
    return readout;
  }

  /** 释放全部已挂载的自定义画面实例与共享 WebGL 上下文，防止切换作品或导出结束时泄漏显存。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.instances.values()) disposeMountedSurface(entry);
    this.instances.clear();
    this.webglRenderer?.dispose();
    this.webglRenderer = undefined;
    this.webglBacking = undefined;
    this.actors.dispose();
    this.canvas2dBacking = undefined;
    this.canvas2dCtx = undefined;
    this.readoutCanvas = undefined;
    this.readoutCtx = undefined;
  }
}
