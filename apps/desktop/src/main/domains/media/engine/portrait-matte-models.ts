import { createHash } from 'node:crypto';
import { constants, lstatSync, mkdirSync } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { awaitWithAbort } from '../../../infra/abort.js';
import { workPath } from '../../../infra/acp-policy.js';
import { downloadFileResumable, fetchDesktopModel } from '../../../infra/download/index.js';
import { compositionAssets } from './composition-assets.js';

/** 两份 Apache-2.0 权重只按需下载。固定版本与内容指纹，不从可写配置接受模型或地址。 */
export const portraitMatteModels = {
  pphumanseg: {
    filename: 'human_segmentation_pphumanseg_2023mar.onnx',
    sha256: '552d8a984054e59b5d773d24b9b12022b22046ceb2bbc4c9aaeaceb36a9ddf24',
    mirrors: [
      'https://huggingface.co/opencv/human_segmentation_pphumanseg/resolve/e876e63603f6c65c1a22576bfd5fc7c07ecf9eb9/human_segmentation_pphumanseg_2023mar.onnx',
    ],
    maxBytes: 16 * 1024 * 1024,
    size: '6 MB',
  },
  modnet: {
    filename: 'modnet_photographic_portrait_matting.onnx',
    sha256: '07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9',
    mirrors: [
      'https://huggingface.co/DavG25/modnet-pretrained-models/resolve/903cc06311b3b12071edfa1b42b534e4a31c718a/models/modnet_photographic_portrait_matting.onnx',
    ],
    maxBytes: 48 * 1024 * 1024,
    size: '25 MB',
  },
} as const;

export type PortraitMatteVariant = keyof typeof portraitMatteModels;
interface ModelSpec {
  readonly filename: string;
  readonly sha256: string;
  readonly mirrors: readonly string[];
  readonly maxBytes: number;
  readonly size: string;
}

const pending = new Map<string, Promise<Uint8Array>>();

function matches(bytes: Uint8Array, sha256: string) {
  return createHash('sha256').update(bytes).digest('hex') === sha256;
}

async function readVerified(path: string, spec: ModelSpec, signal: AbortSignal) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('人像抠像模型必须是独立文件');
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await file.stat();
    if (info.dev !== stat.dev || info.ino !== stat.ino || info.nlink !== 1) {
      throw new Error('读取时人像抠像模型已变化');
    }
    if (info.size > spec.maxBytes) return;
    const bytes = await file.readFile({ signal });
    if (matches(bytes, spec.sha256)) return bytes;
  } finally {
    await file.close();
  }
}

async function ensureModel(path: string, spec: ModelSpec, signal: AbortSignal) {
  const local = await readVerified(path, spec, signal);
  if (local) return local;
  try {
    await downloadFileResumable({
      // 工作台预览、离屏抽检和导出都在此处补齐权重，统一沿用语音模型的代理配置。
      fetch: fetchDesktopModel,
      mirrors: spec.mirrors,
      destinationPath: path,
      expectedSha256: spec.sha256,
      maxBytes: spec.maxBytes,
      signal,
    });
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(
      '请联网自动下载离线人像抠像模型（约 ' +
        spec.size +
        '）：' +
        (error instanceof Error ? error.message : '下载失败'),
      { cause: error },
    );
  }
  // 即使下载器已经核验哈希，跨进程传输前仍校验本次实际读取的字节。
  const bytes = await readVerified(path, spec, signal);
  if (!bytes) throw new Error('离线人像抠像模型 SHA-256 校验失败');
  return bytes;
}

/** 同一配置目录下同一文件只启动一次下载，失败后移除在途记录，后续请求可以续传。 */
export function loadVerifiedPortraitModel(spec: ModelSpec, signal: AbortSignal) {
  signal.throwIfAborted();
  const root = process.env.LINETEST_CONFIG_DIR?.trim() || join(homedir(), '.linetest');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = workPath(root, join('models', 'matting', spec.filename));
  const existing = pending.get(file);
  if (existing) return awaitWithAbort(existing, signal);
  const promise = ensureModel(file, spec, signal).finally(() => pending.delete(file));
  pending.set(file, promise);
  return promise;
}

/** 仅复用构图检测随包发布的 WASM，开发与打包路径分别从应用根与资源根解析。 */
export async function readPortraitMatteRuntime(signal: AbortSignal, runtimeDir?: string) {
  let dir = runtimeDir;
  if (!dir) {
    const { app } = await import('electron');
    dir = app.isPackaged
      ? join(process.resourcesPath, 'composition')
      : join(app.getAppPath(), 'resources', 'composition');
  }
  const [filename, hash] = compositionAssets.runtime;
  const bytes = await readFile(join(dir, filename), { signal }).catch(() => {
    signal.throwIfAborted();
    throw new Error('人像抠像运行时缺失，请重新安装应用');
  });
  if (!matches(bytes, hash)) throw new Error('人像抠像运行时校验失败，请重新安装应用');
  return bytes;
}
