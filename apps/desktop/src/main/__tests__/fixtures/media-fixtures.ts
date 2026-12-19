import { executeVideoTool } from '../../workbench/director-work-port.js';
import { chmodSync, lstatSync, readdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { removeProcessFixture } from './process-directory.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  WorkDocumentSchema,
  WorkCommandSchema,
  ClipSchema,
  VideoToolSchemas,
  type VideoToolName,
} from '@linetest/contracts';
import { unavailableFrames } from '../../infra/ports.js';
import { AppConfigStore } from '../../infra/config/config-store.js';
import { WorkbenchHostController } from '../../workbench/workbench-controller.js';

// Windows 下 Electron 的递归删除不能移除只读快照。只处理本夹具独占的普通文件，
// 遇到目录联接点、符号链接或硬链接时不穿透、不更改目标权限。
function unlockFixtureFiles(directory: string) {
  for (const item of readdirSync(directory, { withFileTypes: true })) {
    if (item.isSymbolicLink()) continue;
    const file = join(directory, item.name);
    if (item.isDirectory()) unlockFixtureFiles(file);
    if (!item.isFile()) continue;
    const stat = lstatSync(file);
    if (stat.nlink === 1 && !(stat.mode & 0o200)) chmodSync(file, 0o600);
  }
}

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
    if (process.platform === 'win32') unlockFixtureFiles(root);
    await removeProcessFixture(root);
  }
}

/** 模板接线测试模拟离屏试跑，真实渲染由画布测试覆盖。 */
export function withTemplateWork(run: Parameters<typeof withMediaWork>[0]) {
  return withMediaWork(run, { frames: { ...unavailableFrames, async smokeRenderSurface() {} } });
}

/** 宿主内部建立合成测试前态，保留领域校验与撤销记录，不给渲染进程开放编辑权限。 */
export function applyFixture(host: WorkbenchHostController, input: unknown) {
  const editor = host['current']?.editor;
  if (!editor) throw new Error('缺少测试作品');
  editor.command(
    Array.isArray(input)
      ? WorkCommandSchema.array().min(1).parse(input)
      : WorkCommandSchema.parse(input),
  );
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

/** 复用当前作品注入 ACP 的真实工具和服务，测试不启动外部智能体。 */
export async function callDirector(
  host: WorkbenchHostController,
  name: VideoToolName,
  input: unknown,
) {
  const current = host['current'];
  if (!current) throw new Error('请先打开作品');
  const output = await executeVideoTool(host['ctx'], current, {
    name,
    input,
    signal: new AbortController().signal,
  });
  return VideoToolSchemas[name].output.parse(output);
}

/** 各项编辑先生成修改卡，再走工作台审阅入口。 */
export async function acceptEdit(
  host: WorkbenchHostController,
  name: VideoToolName,
  input: unknown,
) {
  const result = await callDirector(host, name, input);
  if (!('card' in result) || !result.card) throw new Error('缺少修改卡');
  if (result.card.status !== 'accepted')
    await host.dispatch(acceptCardRequest(host, result.card.cardId));
  return result;
}

/** 模拟点击时携带工作台快照中的版本，过期待审场景另行保存原请求。 */
export function reviewVersion(host: WorkbenchHostController, id: string | undefined) {
  for (const m of host.getSnapshot().session.messages)
    for (const item of m.items)
      if (item.kind === 'modification' && item.card.cardId === id && item.card.reviewVersion)
        return item.card.reviewVersion;
  // 已结卡或其他会话没有可用版本，仍由实际审阅入口判定状态。
  return '0'.repeat(64);
}

/** 从同一次工作台快照取出单卡审阅版本。 */
export function acceptCardRequest(host: WorkbenchHostController, cardId: string) {
  return {
    type: 'review_card',
    action: 'accept',
    cardId,
    reviewVersion: reviewVersion(host, cardId),
  } as const;
}
