import { linkSync, lstatSync, mkdirSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import { PublishedScenePathSchema, StagingScenePathSchema } from '@linetest/contracts';
import { workPath } from './acp-policy.js';

/** 恢复日志中的路径和文件系统身份只用于核对本次转正的原件。 */
export const SceneFileIdentitySchema = z.strictObject({
  name: StagingScenePathSchema,
  device: z.string(),
  inode: z.string(),
});
/** 同名文件被替换后具有不同的文件系统身份。 */
export type SceneFileIdentity = z.infer<typeof SceneFileIdentitySchema>;
/** 正式路径由契约中的规范相对路径推导，磁盘日志也不能指定任意目的地。 */
export function publishedName(name: string) {
  return PublishedScenePathSchema.parse(
    StagingScenePathSchema.parse(name).replace('scenes/.staging/', 'scenes/'),
  );
}
/** 记下 inode 以识别跨进程中断时留下的独占链接；同名的其他文件永不覆盖。 */
export function stagedIdentity(directory: string, name: string): SceneFileIdentity {
  const stat = lstatSync(workPath(directory, StagingScenePathSchema.parse(name)), { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n) throw new Error('暂存候选必须是独立普通文件');
  return { name, device: String(stat.dev), inode: String(stat.ino) };
}
function inspect(path: string, id: SceneFileIdentity) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat) return 'missing';
  return stat.isFile() && String(stat.dev) === id.device && String(stat.ino) === id.inode
    ? 'same'
    : 'other';
}
/** 保留暂存原件直至正式清单提交，创建正式名字失败不会删除无关文件。 */
export function linkCandidates(directory: string, files: readonly SceneFileIdentity[]) {
  for (const file of files) {
    const source = workPath(directory, file.name),
      target = workPath(directory, publishedName(file.name));
    if (inspect(source, file) !== 'same') throw new Error('候选文件已变化');
    mkdirSync(dirname(target), { recursive: true });
    linkSync(source, target);
  }
}
/** 清单 rename 是提交点：此前移除本批正式链接，此后移除暂存名字。重复执行安全。 */
export function settleCandidates(
  directory: string,
  files: readonly SceneFileIdentity[],
  committed: boolean,
) {
  for (const file of files) {
    const source = workPath(directory, file.name),
      target = workPath(directory, publishedName(file.name));
    if (committed && inspect(target, file) !== 'same')
      throw new Error('已提交的画面文件缺失或已替换');
    const remove = committed ? source : target;
    if (inspect(remove, file) === 'same') unlinkSync(remove);
  }
}
/** 拒绝或恢复拒绝记录时，仅清理当时审阅的文件身份。 */
export function discardFiles(directory: string, files: readonly SceneFileIdentity[]) {
  for (const file of files) {
    const path = workPath(directory, file.name);
    if (inspect(path, file) === 'same') unlinkSync(path);
  }
}
