import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { PublishedScenePathSchema, StagingScenePathSchema } from '@linetest/contracts';
import { workPath } from '../acp-policy.js';
import { writeFileAtomic } from '../atomic-fs.js';

/** 用设备和 inode 区分同名文件的不同版本。 */
export const fileIdentitySchema = z.strictObject({ device: z.string(), inode: z.string() });
type FileIdentity = z.infer<typeof fileIdentitySchema>;
/** 旧版恢复日志直接链接暂存原件，只记录了原件身份。 */
export const SceneFileIdentitySchema = fileIdentitySchema.extend({ name: StagingScenePathSchema });
type SceneFileIdentity = z.infer<typeof SceneFileIdentitySchema>;
/** 快照名与暂存路径分离，SHA-256 与原件身份随修改卡持久化。 */
export const frozenSceneSchema = SceneFileIdentitySchema.extend({
  key: z.hash('sha256'),
  sha256: z.hash('sha256'),
});
type FrozenScene = z.infer<typeof frozenSceneSchema>;
/** 新版日志另存实际将要链接的固化副本身份，用于撤销部分转正。 */
export const promotionSchema = z.union([
  frozenSceneSchema.extend({ published: fileIdentitySchema }),
  SceneFileIdentitySchema,
]);
type Promotion = z.infer<typeof promotionSchema>;

/** 清单与候选一律对实际落盘字节计算摘要。 */
export function sha256(bytes: string | Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}
/** 正式路径由契约中的规范相对路径推导，磁盘日志也不能指定任意目的地。 */
export function publishedName(name: string) {
  return PublishedScenePathSchema.parse(
    StagingScenePathSchema.parse(name).replace('scenes/.staging/', 'scenes/'),
  );
}
function identity(stat: { dev: bigint; ino: bigint }): FileIdentity {
  return { device: String(stat.dev), inode: String(stat.ino) };
}
/** 只匹配普通文件本身；清理和恢复不会跟随新换入的末端软链接。 */
export function matchesFile(path: string, id: FileIdentity) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return !!stat && stat.isFile() && String(stat.dev) === id.device && String(stat.ino) === id.inode;
}
function entryPath(directory: string, name: string) {
  return join(workPath(directory, dirname(name)), basename(name));
}
function snapshotPath(directory: string, key: string) {
  return workPath(directory, '.linetest/staged-snapshots/' + z.hash('sha256').parse(key));
}
/** 通过同一文件描述符取得身份和内容，拒绝软链接和其他文件的硬链接别名。 */
function readCandidate(path: string) {
  const fd = openSync(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n) throw new Error('暂存候选必须是独立普通文件');
    return { ...identity(stat), bytes: readFileSync(fd) };
  } finally {
    closeSync(fd);
  }
}
/** 兼容未带指纹的旧版拒绝记录。 */
export function stagedIdentity(directory: string, name: string): SceneFileIdentity {
  const stat = lstatSync(workPath(directory, StagingScenePathSchema.parse(name)), { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n) throw new Error('暂存候选必须是独立普通文件');
  return { name, ...identity(stat) };
}
/** 制卡前将每个原件复制到宿主私有只读文件；一次制卡失败只清理本次副本。 */
export function freezeScenes(directory: string, cardId: string, names: readonly string[]) {
  const files: FrozenScene[] = [];
  try {
    mkdirSync(workPath(directory, '.linetest/staged-snapshots'), { recursive: true, mode: 0o700 });
    for (const name of names) {
      const { bytes, ...id } = readCandidate(
        workPath(directory, StagingScenePathSchema.parse(name)),
      );
      const key = sha256(JSON.stringify([cardId, name]));
      writeFileAtomic(snapshotPath(directory, key), bytes, { mode: 0o400 });
      files.push({ name, ...id, key, sha256: sha256(bytes) });
    }
    return files;
  } catch (error) {
    removeSnapshots(directory, files);
    throw error;
  }
}
/** 只认制卡时的原件及其字节；接受前再次检查时也不采用暂存路径来发布。 */
export function readReviewedSource(directory: string, file: FrozenScene) {
  let source: ReturnType<typeof readCandidate>;
  try {
    source = readCandidate(workPath(directory, file.name));
  } catch (cause) {
    throw new Error('暂存候选在制卡后已缺失或无法校验，请重新提案', { cause });
  }
  const { bytes, device, inode } = source;
  if (device !== file.device || inode !== file.inode || sha256(bytes) !== file.sha256)
    throw new Error('暂存候选在制卡后已变化，请重新提案');
  return bytes;
}
/** 试看与接受均核对原件。丢失的副本只能从身份和摘要都相符的原件重建。 */
export function verifyScene(directory: string, file: FrozenScene) {
  const bytes = readReviewedSource(directory, file);
  const path = snapshotPath(directory, file.key);
  if (!lstatSync(path, { throwIfNoEntry: false })) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileAtomic(path, bytes, { mode: 0o400 });
  }
  const snapshot = readCandidate(path);
  if (sha256(snapshot.bytes) !== file.sha256) throw new Error('候选固化副本校验失败');
  return { ...file, published: { device: snapshot.device, inode: snapshot.inode } };
}
/** 只链接已核对的独立副本，暂存原件的可写句柄无法改变正式画面。 */
export function linkCandidates(
  directory: string,
  files: readonly ReturnType<typeof verifyScene>[],
) {
  for (const file of files) {
    const source = snapshotPath(directory, file.key);
    const target = workPath(directory, publishedName(file.name));
    if (!matchesFile(source, file.published)) throw new Error('候选固化副本已变化');
    mkdirSync(dirname(target), { recursive: true });
    linkSync(source, target);
  }
}
function publishedIdentity(file: Promotion) {
  return 'published' in file ? file.published : file;
}
/** 旧日志遇到相同清单摘要时，还需核对全部正式链接。 */
export function hasPublishedScenes(directory: string, files: readonly Promotion[]) {
  return files.every((file) =>
    matchesFile(entryPath(directory, publishedName(file.name)), publishedIdentity(file)),
  );
}
/** 清单提交前只撤销本批正式链接；提交后只删除对应的暂存原件。重复执行安全。 */
export function settleCandidates(
  directory: string,
  files: readonly Promotion[],
  committed: boolean,
) {
  if (committed) {
    if (!hasPublishedScenes(directory, files)) throw new Error('已提交的画面文件缺失或已替换');
    discardFiles(directory, files);
    return;
  }
  for (const file of files) {
    const path = entryPath(directory, publishedName(file.name));
    if (matchesFile(path, publishedIdentity(file))) unlinkSync(path);
  }
}
/** 拒绝时保留替换进来的其他文件，只删除原先关联的文件身份。 */
export function discardFiles(directory: string, files: readonly SceneFileIdentity[]) {
  for (const file of files) {
    const path = entryPath(directory, file.name);
    if (matchesFile(path, file)) unlinkSync(path);
  }
}
/** 正式名字或回滚状态已确定后，清理对应的宿主缓存名字。 */
export function removeSnapshots(
  directory: string,
  files: readonly (SceneFileIdentity | FrozenScene)[],
) {
  for (const file of files) {
    if (!('key' in file)) continue;
    const path = snapshotPath(directory, file.key);
    if (lstatSync(path, { throwIfNoEntry: false })) unlinkSync(path);
  }
}
