import type { FrameSurface } from '@linetest/scene-runtime';
import { SurfaceHost } from '@linetest/scene-runtime/browser';

const compiledScenes = new Map<string, string>();
const surfaceAssets = new Map<string, { mimeType: string; bytes: Uint8Array }>();
let surfaceHost: SurfaceHost | undefined;

/** 获取离屏窗口内复用的持久化 SurfaceHost，按需加载预先注入的素材字节。 */
export function ensureSurfaceHost(): SurfaceHost {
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

/** 预先缓存主进程编译好的自定义画面源码，避免逐帧跨进程传输大段源码。 */
export async function loadCompiledScene(path: string, compiledSource: string): Promise<void> {
  compiledScenes.set(path, compiledSource);
}

/** 读取已缓存的编译后源码。 */
export function getCompiledScene(path: string): string | undefined {
  return compiledScenes.get(path);
}

/** 预先注入作品内登记的图片或 3D 模型字节，供离屏 Canvas 2D / Three.js 离线读取。 */
export async function loadSurfaceAsset(
  assetId: string,
  mimeType: string,
  bytesBase64: string,
): Promise<void> {
  if (surfaceAssets.has(assetId)) return;
  const binary = atob(bytesBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  surfaceAssets.set(assetId, { mimeType, bytes });
}

/** 在离屏页内复用持久化 SurfaceHost 渲染单帧 Canvas 2D / Three.js 无损 PNG。 */
export async function renderSurfaceFrame(
  surface: FrameSurface,
  compiledSource: string,
): Promise<string> {
  return ensureSurfaceHost().renderFrame(surface, compiledSource, {
    format: 'png',
    resolutionScale: 1,
  });
}

/** 窗口卸载时释放表面宿主、源码缓存与素材缓存。 */
export function disposeSurfaceResources(): void {
  surfaceHost?.dispose();
  surfaceHost = undefined;
  surfaceAssets.clear();
  compiledScenes.clear();
}
