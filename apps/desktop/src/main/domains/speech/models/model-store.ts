import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, rename, rm, rmdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { z } from 'zod';
import {
  InstalledLocalModelSchema,
  SafeRelativeDirSchema,
  type InstalledLocalModel,
  type LocalModelCapability,
} from '@linetest/contracts';
import { canonicalPath } from '../../../infra/acp-policy.js';
import { writeFileAtomic } from '../../../infra/atomic-fs.js';
import { isTemporaryLocation } from '../../../infra/config/projects-directory.js';
import { detectLocalModel, detectLocalModels } from './model-detector.js';

export const manifest = 'linetest-model.json';
const registry = 'imported-models.json';
const imported = z.strictObject({
  directory: z.string().refine(isAbsolute),
  model: InstalledLocalModelSchema.refine(
    (m) => m.source === 'imported' && m.id === m.directoryName,
  ),
});
type Registration = z.infer<typeof imported>;

/** 根目录在用户选择时解析一次，后续绝不能跟随被替换的根目录或子路径。 */
export function libraryPath(root: string, name: string) {
  const path = join(root, name);
  if (canonicalPath(path) !== path || !within(root, path))
    throw new Error('模型库路径包含链接或越界');
  return path;
}

function within(root: string, path: string) {
  const diff = relative(root, path);
  return !isAbsolute(diff) && diff !== '..' && !diff.startsWith('..' + sep);
}

function separate(a: string, b: string) {
  if (within(a, b) || within(b, a)) throw new Error('模型库和来源目录不能重叠');
}

function readJson(path: string): unknown {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 ** 2)
    throw new Error('模型清单无效');
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function readImports(root: string) {
  const path = libraryPath(root, registry);
  if (!lstatSync(path, { throwIfNoEntry: false })) return [];
  try {
    return imported.array().parse(readJson(path));
  } catch {
    throw new Error('导入模型登记表损坏，已保留原文件');
  }
}

export function writeImports(root: string, records: Registration[]) {
  const path = libraryPath(root, registry);
  mkdirSync(root, { recursive: true });
  writeFileAtomic(path, JSON.stringify(records));
}

export function downloaded(root: string, id: string) {
  if (!SafeRelativeDirSchema.safeParse(id).success) return;
  const path = libraryPath(root, id);
  const file = libraryPath(path, manifest);
  if (!lstatSync(file, { throwIfNoEntry: false })) return;
  const model = InstalledLocalModelSchema.parse(readJson(file));
  if (model.source !== 'downloaded' || model.id !== id || model.directoryName !== id)
    throw new Error('模型清单与目录不匹配');
  return model;
}

export function listDownloads(root: string) {
  if (!lstatSync(libraryPath(root, ''), { throwIfNoEntry: false })) return [];
  return readdirSync(root, { withFileTypes: true }).flatMap((item) => {
    if (!item.isDirectory()) return [];
    const model = downloaded(root, item.name);
    return model ? [model] : [];
  });
}

/** 递归只计普通文件，不读取权重内容，也不允许链接将字典和分词器引向目录外。 */
export async function treeSize(root: string): Promise<number> {
  let total = 0;
  const pending = [root];
  for (let path = pending.pop(); path; path = pending.pop()) {
    for (const item of await readdir(path, { withFileTypes: true })) {
      const child = join(path, item.name);
      if (item.isDirectory()) pending.push(child);
      else if (item.isFile()) total += lstatSync(child).size;
      else throw new Error('模型目录包含链接或特殊文件');
    }
  }
  return total;
}

/** 仅原子更新登记表。外部源路径只存在于登记记录中，公开摘要只使用稳定 ID。 */
export async function registerModels(root: string, source: string, hint?: LocalModelCapability) {
  const directory = canonicalPath(source);
  separate(root, directory);
  const matches = detectLocalModels(directory, hint);
  const records: Registration[] = [];
  for (const match of matches) {
    const architecture = match.settings.architecture;
    if (architecture === 'vits') throw new Error('当前模型库契约尚不支持登记 VITS');
    const location = architecture === 'qwen3_tts_mlx' ? match.directory : directory;
    const id = 'import-' + createHash('sha256').update(location).digest('hex').slice(0, 24);
    const model = InstalledLocalModelSchema.parse({
      id,
      directoryName: id,
      name: match.name,
      capability: match.capability,
      architecture,
      supportsCloning: match.supportsCloning,
      speakers: match.speakers,
      source: 'imported',
      installedAt: new Date().toISOString(),
      sizeBytes: await treeSize(location),
      verified: true,
    });
    records.push({ directory: location, model });
  }
  const [first] = records;
  if (!first) throw new Error('请选择模型目录');
  const others = readImports(root).filter(
    (old) => !records.some((entry) => entry.model.id === old.model.id),
  );
  writeImports(root, [...others, ...records]);
  return first.model;
}

/** 每次推理重新核对登记目录和实际文件，绝不复用旧清单中的文件路径；导入表损坏不影响已下载模型。 */
export function resolveModel(root: string, id: string) {
  const local = downloaded(root, id);
  const record = local ? undefined : readImports(root).find((item) => item.model.id === id);
  const model = local ?? record?.model;
  if (!model) throw new Error('请先安装或选择本地模型');
  const directory = record?.directory ?? libraryPath(root, model.directoryName);
  if (realpathSync.native(directory) !== directory) throw new Error('本地模型目录已改变');
  const match = detectLocalModel(directory, model.capability);
  if (
    match.settings.architecture !== model.architecture ||
    match.supportsCloning !== model.supportsCloning
  )
    throw new Error('本地模型与登记信息不一致');
  return match;
}

async function copyModel(root: string, destination: string, model: InstalledLocalModel) {
  const source = libraryPath(root, model.id);
  const target = join(destination, model.id);
  const size = await treeSize(source);
  resolveModel(root, model.id);
  if (size !== model.sizeBytes + lstatSync(join(source, manifest)).size)
    throw new Error('模型文件已改变，无法迁移');
  await cp(source, target, { recursive: true, force: false, errorOnExist: true });
  if ((await treeSize(target)) !== size) throw new Error('迁移文件大小不符');
  resolveModel(destination, model.id);
}

/** 切到已有模型库前核验其非临时目录、不与当前库及导入源重叠且清单完好。 */
export function validateExistingLibrary(root: string, next: string) {
  const target = canonicalPath(next);
  if (isTemporaryLocation(target)) throw new Error('模型库不能使用临时目录');
  separate(root, target);
  for (const item of readImports(root)) separate(item.directory, target);
  listDownloads(target);
  for (const item of readImports(target)) separate(item.directory, target);
  return target;
}

/** 只复制已登记的模型，目标须为空。切换前保留旧库，配置写入失败时仍能沿用旧目录。 */
export async function migrateLibrary(root: string, next: string) {
  const target = canonicalPath(next);
  if (isTemporaryLocation(target)) throw new Error('模型库不能使用临时目录');
  separate(root, target);
  const records = readImports(root);
  for (const item of records) separate(item.directory, target);
  if (lstatSync(target, { throwIfNoEntry: false }) && (await readdir(target)).length)
    throw new Error('请选择空目录作为模型库');
  await mkdir(dirname(target), { recursive: true });
  const staging = await mkdtemp(join(dirname(target), '.models-'));
  try {
    writeImports(staging, records);
    for (const model of listDownloads(root)) await copyModel(root, staging, model);
    // Windows 不能用 rename 替换空目录，rmdir 在出现新内容时会安全失败。
    const replaceEmpty =
      process.platform === 'win32' && lstatSync(target, { throwIfNoEntry: false });
    if (replaceEmpty) await rmdir(target);
    try {
      await rename(staging, target);
    } catch (error) {
      if (replaceEmpty) await mkdir(target, { recursive: true });
      throw error;
    }
    return target;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
