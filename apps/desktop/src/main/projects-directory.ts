import { existsSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { isTemporaryProjectPath } from '@linetest/contracts';

/** 用户在系统临时目录新建作品或课程时的确认结果。 */
export type TemporaryLocationDecision = 'reselect' | 'proceed' | 'cancel';

/** 返回未显式配置时的默认作品库根目录（`~/Movies/Linetest`）。 */
export function defaultProjectsDirectory(home = homedir()): string {
  return join(home, 'Movies', 'Linetest');
}

/**
 * 解析路径的真实磁盘位置；当末端目录尚未创建时，向上解析最近已存在祖先的 `realpath` 再拼回相对段，
 * 避免软链接指向系统临时目录时因目标未落盘而绕过校验。
 */
function resolveRealOrAncestor(targetPath: string): string {
  const absolute = resolve(targetPath);
  const tail: string[] = [];
  let current = absolute;
  while (true) {
    try {
      const real = realpathSync.native(current);
      return tail.length ? join(real, ...tail.reverse()) : real;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return absolute;
      const parent = dirname(current);
      if (parent === current) return absolute;
      tail.push(basename(current));
      current = parent;
    }
  }
}

/** 判断规范化后的绝对路径是否位于指定目录之内或等于该目录本身。 */
function isWithinDirectory(candidate: string, parent: string): boolean {
  const diff = relative(parent, candidate);
  return diff === '' || (!diff.startsWith('..') && !isAbsolute(diff));
}

/**
 * 主进程临时目录综合判定：先复用契约层的常见临时前缀判断，再将目标路径与 `os.tmpdir()`
 * 解析真实路径（`realpath`）后比较，拦截经软链接或自定义 `TMPDIR` 落入系统临时目录的情况。
 */
export function isTemporaryLocation(targetPath: string, systemTmpDir = tmpdir()): boolean {
  if (!targetPath) return false;
  if (isTemporaryProjectPath(targetPath)) return true;
  const realTarget = resolveRealOrAncestor(targetPath);
  if (isTemporaryProjectPath(realTarget)) return true;
  const realTmp = resolveRealOrAncestor(systemTmpDir);
  return isWithinDirectory(realTarget, realTmp);
}

/**
 * 为系统目录选择框准备 `defaultPath`：
 * - 新建作品/课程（`create`）时若目录不存在则递归创建，创建失败回退为 `undefined` 不阻断弹窗；
 * - 打开作品/课程或更改作品库（`open`）时仅在目标目录已存在时传回，避免无意在磁盘新建空目录。
 */
export function preparePickerDefaultPath(
  directory: string,
  mode: 'create' | 'open',
): string | undefined {
  if (!directory) return undefined;
  if (mode === 'create') {
    try {
      mkdirSync(directory, { recursive: true });
      return statSync(directory).isDirectory() ? directory : undefined;
    } catch {
      return undefined;
    }
  }
  try {
    return statSync(directory).isDirectory() ? directory : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 在作品库根目录下为新建作品分配不重名的子目录路径（只做目录名净化与重名顺延，不覆盖已有目录）。
 * 标题经跨平台非法路径字符清洗后用作可读前缀；若清洗后为空则回退为 `work-YYYYMMDD-HHmmss`。
 */
export function allocateWorkDirectory(
  projectsRoot: string,
  title: string,
  now = new Date(),
): string {
  mkdirSync(projectsRoot, { recursive: true });
  const stripped = Array.from(title.trim(), (ch) => (ch.charCodeAt(0) < 32 ? ' ' : ch)).join('');
  const sanitized = stripped
    .replace(/[<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 40);
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    '-',
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0'),
  ].join('');
  const baseName = sanitized || `work-${stamp}`;
  let candidate = join(projectsRoot, baseName);
  let suffix = 2;
  while (existsSync(candidate)) {
    candidate = join(projectsRoot, `${baseName}-${suffix}`);
    suffix += 1;
  }
  return candidate;
}
