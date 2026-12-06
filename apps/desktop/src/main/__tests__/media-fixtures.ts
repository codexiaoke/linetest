import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkDocumentSchema, ClipSchema } from '@linetest/contracts';
import { AppConfigStore } from '../config-store.js';
import { WorkbenchHostController } from '../workbench-controller.js';

/** 测试的应用配置、作品目录、媒体原件都由本用例独占。 */
export async function withMediaWork(
  run: (host: WorkbenchHostController, directory: string, root: string) => Promise<void>,
  options: ConstructorParameters<typeof WorkbenchHostController>[0] = {},
) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'linetest-media-')));
  const directory = join(root, 'work');
  const host = new WorkbenchHostController({
    ...options,
    config: new AppConfigStore(join(root, 'config')),
  });
  try {
    await host.dispatch({ type: 'create_work', directory, title: '../字幕 A' });
    await run(host, directory, root);
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
}
export function currentWork(host: WorkbenchHostController) {
  const { view } = host.getSnapshot();
  if (view.status !== 'base') throw new Error('缺少测试作品');
  return WorkDocumentSchema.parse(view.work);
}

/** 合成带奇数字节扩展块的双声道 PCM，避免用固定 44 字节偏移误算时长。 */
export function tone(frames = 8000, sampleRate = 8000) {
  const bytes = Buffer.alloc(54 + frames * 4);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEJUNK', 8);
  bytes.writeUInt32LE(1, 16);
  bytes.write('fmt ', 22);
  bytes.writeUInt32LE(16, 26);
  bytes.writeUInt16LE(1, 30);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt32LE(sampleRate, 34);
  bytes.writeUInt32LE(sampleRate * 4, 38);
  bytes.writeUInt16LE(4, 42);
  bytes.writeUInt16LE(16, 44);
  bytes.write('data', 46);
  bytes.writeUInt32LE(frames * 4, 50);
  for (let i = 54; i < bytes.length; i += 2) bytes.writeInt16LE(5000, i);
  return bytes;
}

export function voiceClip(id: string, text: string, startTick = 30000) {
  return ClipSchema.parse({
    id,
    title: id,
    range: { startTick, endTick: startTick + 240000 },
    activeTakeId: 'a',
    takes: [{ id: 'a', label: 'A', payload: { kind: 'narration', text, words: [] } }],
  });
}
