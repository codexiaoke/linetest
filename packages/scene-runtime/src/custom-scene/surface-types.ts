import type { DrawActors } from './actor-layer.js';
import type * as THREE from 'three';
import type { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { GLTF, GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import type { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import type { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { RationalFps, WorkVisualTheme } from '@linetest/contracts';
import type { VectorIconCanvasOptions, VectorIconName } from '../core/vector-icons.js';
import type {
  DeterministicRng,
  MotionToolkit,
  SceneAudioReactive,
} from '../motion/motion-toolkit.js';
import type { CompiledCustomSceneModule } from './types.js';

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

/** `Canvas2DFrameContext.drawIcon` 的五参调用元组，保持公开调用签名完全兼容。 */
export type DrawIconArgs = [
  name: VectorIconName | (string & {}),
  x: number,
  y: number,
  size: number,
  options?: VectorIconCanvasOptions,
];

/** 传入 Canvas 2D 自定义画面 `setup(env)` 的只读环境对象。 */
export interface Canvas2DSetupEnv {
  readonly width: number;
  readonly height: number;
  readonly fps: Readonly<RationalFps>;
  readonly totalFrames: number;
  /** 内置字体 ID 到含中文回退的 CSS 字体栈。 */
  readonly fonts: Readonly<Record<string, string>>;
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
  /** 同一批人物共享深度，默认透明叠加到当前逻辑画布。 */
  readonly drawActors: DrawActors;
  /** 在指定坐标与尺寸绘制内置 48 枚线性矢量图标，自动隔离画布状态。 */
  readonly drawIcon: (...args: DrawIconArgs) => void;
  /** 内置 48 枚线性矢量图标名称列表。 */
  readonly icons: readonly VectorIconName[];
  readonly frameIndex: number;
  /** 仅顺接转场的前镜可超出原时长。localFrame 和 timeSec 继续驱动动画，totalFrames 不变，progress 封顶为 1 以免插值越界。 */
  readonly localFrame: number;
  readonly totalFrames: number;
  readonly progress: number;
  readonly timeSec: number;
  readonly width: number;
  readonly height: number;
  readonly fps: Readonly<RationalFps>;
  /** 内置字体 ID 到含中文回退的 CSS 字体栈。 */
  readonly fonts: Readonly<Record<string, string>>;
  readonly theme: Readonly<WorkVisualTheme>;
  readonly props: Readonly<Record<string, unknown>>;
  readonly motion: MotionToolkit;
  readonly audio: SceneAudioReactive;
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
  /** 内置字体 ID 到含中文回退的 CSS 字体栈。 */
  readonly fonts: Readonly<Record<string, string>>;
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
  /** 仅顺接转场的前镜可超出原时长。localFrame 和 timeSec 继续驱动动画，totalFrames 不变，progress 封顶为 1 以免插值越界。 */
  readonly localFrame: number;
  readonly totalFrames: number;
  readonly progress: number;
  readonly timeSec: number;
  readonly width: number;
  readonly height: number;
  readonly fps: Readonly<RationalFps>;
  /** 内置字体 ID 到含中文回退的 CSS 字体栈。 */
  readonly fonts: Readonly<Record<string, string>>;
  readonly theme: Readonly<WorkVisualTheme>;
  readonly props: Readonly<Record<string, unknown>>;
  readonly motion: MotionToolkit;
  readonly audio: SceneAudioReactive;
  readonly rand: DeterministicRng;
  readonly assets: SurfaceSceneAssets;
}

/** 单次表面光栅化选项：导出默认无损 PNG 全分辨率，实时播放可降采样为 WebP。 */
export interface SurfaceRenderOptions {
  readonly format?: 'png' | 'webp';
  readonly quality?: number;
  readonly resolutionScale?: number;
}

/** 已挂载自定义画面所持有、需在淘汰或销毁时释放的 GPU/位图资源集合。 */
export interface TrackedResources {
  readonly bitmaps: Set<ImageBitmap>;
  readonly textures: Set<THREE.Texture>;
  readonly composers: Set<EffectComposer>;
}

/** 宿主 LRU 缓存中的单个已挂载表面实例。 */
export interface MountedSurface {
  readonly key: string;
  readonly runtime: 'canvas2d' | 'three';
  readonly mod: CompiledCustomSceneModule;
  readonly state: unknown;
  readonly resources: TrackedResources;
  readonly scene?: THREE.Scene;
  readonly camera?: THREE.PerspectiveCamera;
  readonly assets: SurfaceSceneAssets;
}
