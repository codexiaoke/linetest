import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

/** 哈希随宿主代码固化，不能信任资源目录里可被一并替换的清单。 */
export const compositionAssets = {
  runtime: ['rten_bg.wasm', 'a61698c3af7f683c19042f46d771ecc9bd8d21243c05b69e0a97aaa0c8874a9e'],
  face: [
    'face_detection_yunet_2023mar.onnx',
    '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
  ],
  subject: [
    'object_detection_nanodet_2022nov.onnx',
    '4b82da9944b88577175ee23a459dce2e26e6e4be573def65b1055dc2d9720186',
  ],
  text: ['inference.onnx', 'a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d'],
} as const;

/** 启动体检只检查本地文件元数据，实际推理前仍须通过 readCompositionAssets 的完整校验。 */
export async function hasCompositionAssets(
  directory: string,
  signal?: AbortSignal,
): Promise<boolean> {
  signal?.throwIfAborted();
  for (const [file] of Object.values(compositionAssets)) {
    const info = await stat(join(directory, file)).catch(() => undefined);
    signal?.throwIfAborted();
    if (!info?.isFile() || info.size <= 0) return false;
  }
  return true;
}

/** 缺失和篡改使用同一公开诊断，不向导演透出本机路径。校验过的字节直接用于本次推理。 */
export class CompositionAssetError extends Error {
  constructor() {
    super('构图模型或运行时缺失或校验失败，请重新安装应用');
  }
}

/** 构建和离屏初始化共用同一份校验，不从网络回退。 */
export async function readCompositionAssets(directory: string, signal?: AbortSignal) {
  async function load([file, hash]: readonly [string, string]) {
    const data = await readFile(join(directory, file), { signal }).catch(() => {
      signal?.throwIfAborted();
      throw new CompositionAssetError();
    });
    if (createHash('sha256').update(data).digest('hex') !== hash) throw new CompositionAssetError();
    return data;
  }
  const { runtime, face, subject, text } = compositionAssets;
  return {
    runtime: await load(runtime),
    face: await load(face),
    subject: await load(subject),
    text: await load(text),
  };
}
