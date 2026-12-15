import { Worker } from 'node:worker_threads';
import { validateCustomSceneCode } from '@linetest/scene-runtime';
import { assertPortableMetadata } from '../registry/metadata.js';
import type { SceneInput } from './props.js';

// 动态分支可能不在抽样帧上执行，显式危险标记必须在试跑前拒绝。
const unsafeMarkup =
  /<\s*\/?\s*(?:script|iframe|object|embed|foreignObject)\b|\bon[a-z]+\s*=|(?:java|vb)script\s*:/i;
const localPath = /file:\/+|\b[a-z]:[\\/]|\/(?:Users|home|private|tmp|var|etc|Volumes)\//i;

/** 只向工作线程送入完成静态检查的纯数据。超时、异常退出和无法识别的响应均不能发布。 */
export async function inspectScenes(inputs: SceneInput[]): Promise<boolean[]> {
  if (!inputs.length) return [];
  for (const { source, props, theme } of inputs) {
    if (Buffer.byteLength(source) > 256 * 1024) throw new Error('画件源码过大');
    assertPortableMetadata({ props, theme });
    if (localPath.test(source)) throw new Error('画件源码不能包含本机路径');
    if (unsafeMarkup.test(source) || unsafeMarkup.test(JSON.stringify(props)))
      throw new Error('画件含危险标记');
    validateCustomSceneCode(source);
  }
  // 开发测试由 Node 24 直接加载 TS，发布包由 electron-vite 生成独立入口。
  const entry = import.meta.url.endsWith('.ts')
    ? new URL('./scene-worker.ts', import.meta.url)
    : (await import('./scene-worker.ts?modulePath')).default;
  const worker = new Worker(entry, {
    workerData: inputs,
    execArgv: [],
    env: {},
    stdout: true,
    stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 },
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<boolean[]>((resolve, reject) => {
      const fail = () => reject(new Error('画件未通过安全、布局或帧确定性检查'));
      timer = setTimeout(fail, 5000 + inputs.length * 250);
      worker.once('error', fail);
      worker.once('exit', fail);
      worker.once('message', (data: unknown) => {
        if (
          Array.isArray(data) &&
          data.length === inputs.length &&
          data.every((value) => typeof value === 'boolean')
        )
          resolve(data);
        else fail();
      });
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}
