import { FILM_FONT_STACKS } from '@linetest/contracts';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { FrameSurface } from '../core/frame-types.js';
import type { DeterministicRng } from '../motion/motion-toolkit.js';
import { createAudioReactive, MOTION_TOOLKIT } from '../motion/motion-toolkit.js';
import type {
  ComposerOptions,
  MountedSurface,
  SurfaceAssetLoader,
  SurfaceSceneAssets,
  ThreeAddons,
  TrackedResources,
} from './surface-types.js';

/** 帧上下文中的共享只读元数据。 */
export interface FrozenFrameMeta {
  readonly fps: FrameSurface['fps'];
  readonly theme: FrameSurface['theme'];
  readonly props: FrameSurface['props'];
  readonly frameRand: DeterministicRng;
}

/** 构造 Canvas 2D 与 Three.js 逐帧上下文共用的只读字段。 */
export function buildCommonFrameFields(
  surface: FrameSurface,
  meta: FrozenFrameMeta,
  assets: SurfaceSceneAssets,
  motion = MOTION_TOOLKIT,
) {
  return {
    frameIndex: surface.frameIndex,
    localFrame: surface.localFrame,
    totalFrames: surface.totalFrames,
    progress: surface.progress,
    timeSec: surface.timeSec,
    width: surface.width,
    height: surface.height,
    fps: meta.fps,
    fonts: FILM_FONT_STACKS,
    theme: meta.theme,
    props: meta.props,
    motion,
    audio: createAudioReactive(surface.audioEnvelope, surface.clipStartSec ?? 0, surface.timeSec),
    rand: meta.frameRand,
    assets,
  };
}

/** 注入给 Three.js 自定义画面的冻结扩展表。 */
export const THREE_ADDONS: ThreeAddons = Object.freeze({
  GLTFLoader,
  RoundedBoxGeometry,
  EffectComposer,
  RenderPass,
  UnrealBloomPass,
  OutputPass,
});

function disposeMaterial(material: THREE.Material): void {
  const record = material as unknown as Record<string, unknown>;
  for (const value of Object.values(record)) {
    if (value instanceof THREE.Texture) value.dispose();
  }
  material.dispose();
}

function disposeThreeScene(scene: THREE.Scene): void {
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

/** 创建离屏或 DOM Canvas 缓冲；优先复用浏览器 OffscreenCanvas。 */
export function createCanvasBacking(
  width: number,
  height: number,
): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/** 构造绑定到宿主本地素材读取器与自动回收表的受控素材桥。 */
export function createSurfaceSceneAssets(
  loader: SurfaceAssetLoader | undefined,
  resources: TrackedResources,
): SurfaceSceneAssets {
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

/** 构造 Three.js 后处理组合器工厂，并自动登记待回收的 EffectComposer。 */
export function makeComposerFactory(params: {
  readonly renderer: THREE.WebGLRenderer;
  readonly defaultScene: THREE.Scene;
  readonly defaultCamera: THREE.PerspectiveCamera;
  readonly renderW: number;
  readonly renderH: number;
  readonly resources: TrackedResources;
}) {
  const { renderer, defaultScene, defaultCamera, renderW, renderH, resources } = params;
  return (
    targetScene: THREE.Scene = defaultScene,
    targetCamera: THREE.Camera = defaultCamera,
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
}

/** 创建已配置 SRGB 与 ACES Filmic 色调映射的共享 WebGLRenderer。 */
export function createSharedWebGLRenderer(
  canvas: OffscreenCanvas | HTMLCanvasElement,
  width: number,
  height: number,
): THREE.WebGLRenderer {
  const renderer = new THREE.WebGLRenderer({
    canvas: canvas as HTMLCanvasElement,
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
  return renderer;
}

/** 深度销毁单个已挂载表面实例及其全部 GPU 纹理、后处理管线与位图资源。 */
export function disposeMountedSurface(entry: MountedSurface): void {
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
