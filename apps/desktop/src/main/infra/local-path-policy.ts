import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { WorkAssetPathSchema } from '@linetest/contracts';

/** 参考文件导入后仍在原位，必须能以可移植的作品内素材路径登记。 */
export const REFERENCE_FOLDER_REL = 'assets/参考图';

export function isReferenceMediaPath(name: string): boolean {
  return (
    name.startsWith(REFERENCE_FOLDER_REL + '/') &&
    /\.(?:png|jpe?g|webp|mp4|mov|webm|wav|mp3|m4a|aac|ogg|flac)$/iu.test(name) &&
    isSafeLocalRelativePath(name) &&
    WorkAssetPathSchema.safeParse(name).success
  );
}

const SYSTEM_PATH =
  /^(?:\/(?:private\/)?etc|\/(?:system|library|proc|sys)|[a-z]:\/(?:windows|programdata))(?:\/|$)/iu;
const CREDENTIAL =
  /secret|credential|password|private[-_ ]?key|api[-_ ]?key|(?:^|[._-])(?:id_(?:rsa|dsa|ecdsa|ed25519)|token|passwd)(?:[._-]|$)/iu;

/** 隐藏项（含 . 和 ..）和凭据既不能直接点名，也不能通过目录枚举或猜测相对路径取得。 */
export function isPrivateLocalName(name: string): boolean {
  return name.startsWith('.') || CREDENTIAL.test(name);
}

function isProtected(path: string): boolean {
  const portable = path.replaceAll('\\', '/');
  if (
    /^[a-z]:\/*$/iu.test(portable) ||
    SYSTEM_PATH.test(portable) ||
    portable.split('/').some(isPrivateLocalName)
  )
    return true;
  const home = homedir();
  const toHome = relative(path, home);
  // 拒绝主目录及其祖先，避免通过 /Users、/home 或盘符根间接放开整个家目录。
  if (!isAbsolute(toHome) && toHome !== '..' && !toHome.startsWith('..' + sep)) return true;
  const fromHome = relative(home, path);
  return /^library(?:[\\/]|$)/iu.test(fromHome) || /^\/private\/?$/iu.test(portable);
}

/** 不允许把链接目标当成用户点名的原件。仅兼容 macOS 的系统临时目录别名。 */
function matchesOriginal(input: string, canonical: string): boolean {
  const absolute = resolve(input);
  const expected =
    process.platform === 'darwin'
      ? absolute.replace(/^\/(var|tmp)(?=\/|$)/u, '/private/$1')
      : absolute;
  return relative(expected, canonical) === '';
}

/** 授权、重新加载与实际打开共用同一道检查。必须在路径折叠之前拦截穿越，且只接受本机绝对路径。 */
export function verifiedLocalPath(input: string) {
  const absolute =
    process.platform === 'win32' ? /^[a-z]:[\\/]/iu.test(input) : /^\/(?!\/)/u.test(input);
  if (!absolute || input.slice(2).includes(':') || isProtected(input)) {
    throw new Error('本地路径不合法或包含敏感内容');
  }
  const path = realpathSync.native(input);
  if (!matchesOriginal(input, path) || isProtected(path)) {
    throw new Error('文件路径包含链接或超出已授权目录边界');
  }
  const stat = lstatSync(path);
  if (!stat.isDirectory() && !(stat.isFile() && stat.nlink === 1)) {
    throw new Error('只允许普通目录或独立文件');
  }
  return { path, stat };
}

/** 核验已登记素材对应的磁盘路径：仅返回存在的普通文件且避开系统与凭据敏感位置。 */
export function safeExistingLocalFile(input: string): string | undefined {
  const absolute =
    process.platform === 'win32' ? /^[a-z]:[\\/]/iu.test(input) : /^\/(?!\/)/u.test(input);
  if (!absolute || input.slice(2).includes(':') || isProtected(input)) return undefined;
  try {
    const path = realpathSync.native(input);
    if (isProtected(path)) return undefined;
    return lstatSync(path).isFile() ? path : undefined;
  } catch {
    return undefined;
  }
}

/** 仅检查相对路径的语法和敏感项。实际读取必须继续按授权 ID 和真实路径校验。 */
export function isSafeLocalRelativePath(relativePath: string) {
  const cleaned = relativePath.replaceAll('\\', '/');
  return (
    cleaned.length > 0 &&
    !isAbsolute(cleaned) &&
    !cleaned.includes(':') &&
    !cleaned.split('/').some(isPrivateLocalName)
  );
}
