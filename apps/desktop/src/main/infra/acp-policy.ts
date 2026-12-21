import type { ToolCallUpdate } from '@agentclientprotocol/sdk';
import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { StagingScenePathSchema } from '@linetest/contracts';
import {
  isReferenceMediaPath,
  REFERENCE_FOLDER_REL,
  verifiedLocalPath,
} from './local-path-policy.js';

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

function pathsOf(call: ToolCallUpdate) {
  const paths = new Set(call.locations?.map((l) => l.path));
  for (const item of call.content ?? []) if (item.type === 'diff') paths.add(item.path);
  if (call.rawInput && typeof call.rawInput === 'object') {
    for (const key of ['path', 'file', 'file_path', 'filePath', 'cwd', 'destination', 'source']) {
      const v: unknown = Reflect.get(call.rawInput, key);
      if (typeof v === 'string') paths.add(v);
    }
  }
  return [...paths];
}
/** ACP 文件操作只信任宿主显式授权的根；一般敏感操作挂起，未知文件操作直接拒绝。 */
export class AcpPolicy {
  private readonly root: string;
  private readonly sources: string[];
  constructor(
    workDir: string,
    sources: readonly string[] = [],
    private readonly configPath = join(homedir(), '.linetest', 'config.json'),
  ) {
    this.root = realpathSync.native(workDir);
    this.sources = sources.map((p) => realpathSync.native(p));
  }
  private isProtectedPath(target: string): boolean {
    return (
      target === join(this.root, 'linetest.json') ||
      within(join(this.root, '.linetest'), target) ||
      within(join(this.root, '.pi'), target)
    );
  }
  private classifyRead(raw: string, target: string): 'allow' | 'deny' {
    // 文件代理也不能借作品内其他路径的链接绕开参考图的文件名和独立文件检查。
    const references = join(this.root, REFERENCE_FOLDER_REL);
    if (within(references, raw) || within(references, target)) {
      if (target !== resolve(raw)) return 'deny';
      const { stat } = verifiedLocalPath(target);
      const name = relative(this.root, target).split(sep).join('/');
      return stat.isDirectory() || isReferenceMediaPath(name) ? 'allow' : 'deny';
    }
    if (![this.root, ...this.sources].some((root) => within(root, target))) return 'deny';
    const stat = statSync(target);
    return stat.isDirectory() || (stat.isFile() && stat.nlink === 1) ? 'allow' : 'deny';
  }
  private classifyWrite(raw: string, target: string): 'allow' | 'deny' {
    const name = relative(this.root, target).split(sep).join('/');
    if (target !== resolve(raw)) return 'deny';
    // 参考文件导入后可能已被片段引用，永远只准新增，不覆盖或改写。
    if (isReferenceMediaPath(name)) {
      return lstatSync(target, { throwIfNoEntry: false }) ? 'deny' : 'allow';
    }
    if (!/^scenes\/\.staging\/[^/]+$/.test(name) || !StagingScenePathSchema.safeParse(name).success)
      return 'deny';
    const stat = lstatSync(target, { throwIfNoEntry: false });
    return !stat || (stat.isFile() && stat.nlink === 1) ? 'allow' : 'deny';
  }
  private classify(
    action: 'read' | 'write' | 'execute' | 'sensitive',
    raw: string,
    target: string,
  ): 'allow' | 'deny' | 'ask' {
    if (target === canonicalPath(this.configPath)) return 'deny';
    if (action === 'read') return this.classifyRead(raw, target);
    if (!within(this.root, target)) return 'deny';
    // 宿主管理的清单、索引与 Pi 配置不能通过工具权限卡取得写入或执行许可。
    if (this.isProtectedPath(target)) return 'deny';
    if (action === 'write') return this.classifyWrite(raw, target);
    return 'ask';
  }
  decide(
    action: 'read' | 'write' | 'execute' | 'sensitive',
    path?: string,
  ): 'allow' | 'deny' | 'ask' {
    if (path === undefined) return action === 'execute' || action === 'sensitive' ? 'ask' : 'deny';
    if (!path.trim()) return 'deny';
    try {
      const raw = isAbsolute(path) ? path : this.root + sep + path;
      return this.classify(action, raw, canonicalPath(raw));
    } catch {
      return 'deny';
    }
  }
  /**
   * Codex 常只上报 command 和 cwd。尽力拦截命令里明示的受保护路径，无法识别动态拼接的路径，
   * 因此即使工作目录合法，普通命令也必须由用户逐次确认。没有命令的 MCP 请求仍按档位处理。
   */
  private codexCommand(input: unknown): 'confirm' | 'deny' | undefined {
    if (!input || typeof input !== 'object') return;
    const command: unknown = Reflect.get(input, 'command');
    const args: unknown = Reflect.get(input, 'args');
    if (typeof command !== 'string' && !Array.isArray(command)) return;
    const text = [command, args]
      .flat()
      .filter((part) => typeof part === 'string')
      .join(' ');
    if (/(?:^|[^\w.-])(?:linetest\.json|\.linetest|\.pi)(?![\w.-])/iu.test(text)) return 'deny';
    // 带引号的绝对路径按整体校验，避免含空格的作品目录被截成外部父目录。
    const words = text.matchAll(/(["'])((?:[a-z]:)?[\\/].*?)\1|[^\s"'`=<>|&;(),]+/giu);
    for (const word of words) {
      const part = word[2] ?? word[0];
      if (!isAbsolute(part) && !/^(?:~|\.\.)[\\/]/u.test(part)) continue;
      if (this.decide('execute', part) === 'deny') return 'deny';
    }
    return 'confirm';
  }
  private actionForKind(kind: ToolCallUpdate['kind']): 'read' | 'write' | 'execute' | 'sensitive' {
    if (kind === 'edit') return 'write';
    if (kind === 'read' || kind === 'search') return 'read';
    return kind === 'execute' ? 'execute' : 'sensitive';
  }
  /** 收集结构化编辑中所有声明的路径；批量操作只要有一项越界便整体拒绝。 */
  permission(
    call: ToolCallUpdate,
    isCodex = false,
  ): { decision: 'ask' | 'confirm' | 'allow' | 'deny'; staging: string[] } {
    const deny = { decision: 'deny' as const, staging: [] };
    if (call.kind === 'delete' || call.kind === 'move') return deny;
    const paths = pathsOf(call);
    const action = this.actionForKind(call.kind);
    const decisions = (paths.length ? paths : [undefined]).map((path) => this.decide(action, path));
    if (decisions.includes('deny')) return deny;
    if (isCodex && action !== 'write') {
      const decision = this.codexCommand(call.rawInput);
      if (decision) return { decision, staging: [] };
    }
    if (decisions.includes('ask')) return { decision: 'ask', staging: [] };
    const writes = action === 'write' ? paths.map((path) => this.file('write', path)) : [];
    // 原生编辑完成后只把画面源码交给修改卡，参考图由导演另行导入。
    const staging = writes.filter((path) => within(join(this.root, 'scenes/.staging'), path));
    // 已存在的暂存字节可能被待审卡引用，新提案使用独立文件名。
    return staging.some((path) => existsSync(path)) ? deny : { decision: 'allow', staging };
  }
  /** 返回本次校验使用的同一真实路径；后续文件代理不再重新解析原始请求路径。 */
  file(action: 'read' | 'write', path: string) {
    const raw = isAbsolute(path) ? path : this.root + sep + path;
    const target = canonicalPath(raw);
    if (!path.trim() || this.classify(action, raw, target) !== 'allow')
      throw new Error('宿主拒绝访问该路径');
    if (action === 'read' && !statSync(target).isFile()) throw new Error('只能读取普通文件');
    return target;
  }
}
