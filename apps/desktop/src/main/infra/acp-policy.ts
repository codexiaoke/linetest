import type { ToolCallUpdate } from '@agentclientprotocol/sdk';
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { StagingScenePathSchema } from '@linetest/contracts';

/** 从最近的已存在祖先解析缺失的末端；悬空软链、不可访问祖先及穿越段均失败关闭。 */
export function canonicalPath(path: string): string {
  if (
    !isAbsolute(path) ||
    path.includes('\0') ||
    path.split(/[\\/]/).some((p) => p === '..' || p.startsWith('~'))
  )
    throw new Error('路径不明确');
  const absolute = resolve(path);
  if (lstatSync(absolute, { throwIfNoEntry: false })) return realpathSync.native(absolute);
  const parent = dirname(absolute);
  if (parent === absolute) throw new Error('路径没有有效祖先');
  return join(canonicalPath(parent), basename(absolute));
}
function within(root: string, path: string) {
  const value = relative(root, path);
  return value !== '..' && !value.startsWith('..' + sep) && !isAbsolute(value);
}
/** 作品管理目录和文件须保持其原始相对位置；连向作品内另一文件的别名也禁止修改。 */
export function workPath(workDir: string, name: string): string {
  const root = realpathSync.native(workDir);
  if (isAbsolute(name) || name.split(/[\\/]/).includes('..')) throw new Error('作品路径越界');
  const path = resolve(root, name);
  if (!within(root, path) || canonicalPath(path) !== path)
    throw new Error('作品路径包含链接或越界');
  return path;
}

/** 权限请求可能只带调用 ID。仅保留本轮报告中的结构化路径，不缓存命令、补丁正文或工具参数。 */
export function fileAccess(call: ToolCallUpdate) {
  const paths = new Set(call.locations?.map((l) => l.path));
  let write = call.kind === 'edit' || call.kind === 'delete' || call.kind === 'move';
  for (const item of call.content ?? []) {
    if (item.type !== 'diff') continue;
    write = true;
    paths.add(item.path);
  }
  if (call.rawInput && typeof call.rawInput === 'object') {
    for (const key of [
      'path',
      'file',
      'file_path',
      'filePath',
      'destination',
      'source',
      'move_path',
    ]) {
      const v: unknown = Reflect.get(call.rawInput, key);
      if (typeof v === 'string') paths.add(v);
    }
  }
  return { paths, write };
}

type FileAccess = ReturnType<typeof fileAccess>;
type Permission =
  { decision: 'allow'; staging: string[] } | { decision: 'deny'; staging: []; reason: string };

/** 只有政策拒绝的说明可以原样送给导演，不外发系统异常或文件内容。 */
export class FileDenied extends Error {}

function sameFile(path: string, protectedPath: string) {
  if (relative(protectedPath, path) === '') return true;
  const file = statSync(path, { throwIfNoEntry: false });
  if (!file || file.nlink < 2 || !file.isFile()) return false;
  const other = statSync(protectedPath, { throwIfNoEntry: false });
  return other?.dev === file.dev && other.ino === file.ino;
}

/** 只核对显式文件目标。外接智能体负责命令沙箱，宿主工具仍须各自验证输入与授权。 */
export class AcpPolicy {
  private readonly root: string;
  private readonly staging: string;
  constructor(
    workDir: string,
    private readonly configPath: string,
  ) {
    this.root = realpathSync.native(workDir);
    this.staging = join(this.root, 'scenes/.staging');
  }

  private managedPath(path: string) {
    if (sameFile(path, join(this.root, 'linetest.json'))) return 'linetest.json';
    for (const dir of ['.linetest', '.pi']) {
      if (within(join(this.root, dir), path)) return relative(this.root, path).split(sep).join('/');
    }
  }

  /** 原生编辑完成后再次检查候选文件，避免等待期间路径被替换成链接。 */
  stagedPath(path: string) {
    const name = relative(this.root, path).split(sep).join('/');
    const target = workPath(this.root, name);
    const stat = statSync(target);
    if (!this.isStaging(target) || !stat.isFile() || stat.nlink !== 1)
      throw new Error('画面暂存文件无效');
    return name;
  }

  private isStaging(target: string) {
    const name = relative(this.root, target).split(sep).join('/');
    return dirname(target) === this.staging && StagingScenePathSchema.safeParse(name).success;
  }

  private checkWrite(raw: string, target: string) {
    const managed = this.managedPath(target) ?? this.managedPath(raw);
    if (managed)
      throw new FileDenied(
        `「${managed}」归 Linetest 管，不能直接改。要看作品用 inspect_work，改时间轴用 edit_timeline，改画面用 write_scene。`,
      );
    if (!within(this.staging, raw) && !within(this.staging, target)) return;
    if (target !== resolve(raw) || !this.isStaging(target))
      throw new FileDenied(
        `「${relative(this.root, raw).split(sep).join('/')}」不能当画面草稿。画面源码直接新建在 scenes/.staging/ 下，用 .ts 或 .tsx 结尾，不要用链接。`,
      );
    if (lstatSync(target, { throwIfNoEntry: false }))
      throw new FileDenied(
        `「scenes/.staging/${basename(target)}」已经有了，可能有修改卡在用它。换一个新文件名再写。`,
      );
  }

  private resolveFile(write: boolean, path: string) {
    if (!path.trim()) throw new Error('文件路径为空');
    const raw =
      path === '~/.linetest/config.json'
        ? this.configPath
        : isAbsolute(path)
          ? path
          : this.root + sep + path;
    const target = canonicalPath(raw);
    // 使用自定义配置目录时仍保护默认凭据位置，不读取另一份配置。
    if (
      relative(join(homedir(), '.linetest', 'config.json'), target) === '' ||
      sameFile(target, canonicalPath(this.configPath))
    )
      throw new FileDenied(
        '「~/.linetest/config.json」里存着用户的 Key，不能读也不能写。要用模型或配音，直接调 Linetest 的工具，它们已经配好了。',
      );
    if (write) this.checkWrite(raw, target);
    return target;
  }

  /** 批量操作逐项核对，包括移动的两端。没有文件目标的命令与工具无需宿主推断路径。 */
  permission(call: ToolCallUpdate, reported?: FileAccess): Permission {
    const access = fileAccess(call);
    const write = access.write || reported?.write === true;
    const staging = new Set<string>();
    for (const path of new Set([...access.paths, ...(reported?.paths ?? [])])) {
      try {
        const target = this.resolveFile(write, path);
        if (write && this.isStaging(target)) staging.add(target);
      } catch (error) {
        const reason =
          error instanceof FileDenied
            ? error.message
            : `看不出「${path}」实际指向哪里。换成不含 ..、~ 和失效链接的完整路径再试。`;
        return { decision: 'deny', staging: [], reason };
      }
    }
    return { decision: 'allow', staging: [...staging] };
  }

  /** 文件代理始终打开校验后的真实路径，不再解析请求中的别名。 */
  file(action: 'read' | 'write', path: string) {
    const target = this.resolveFile(action === 'write', path);
    if (action === 'read' && !statSync(target).isFile()) throw new Error('只能读取普通文件');
    return target;
  }
}
