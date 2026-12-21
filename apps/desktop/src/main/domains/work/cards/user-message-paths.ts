import { homedir } from 'node:os';
import {
  addAuthorizedDocument,
  addAuthorizedFolder,
  classifyLocalFile,
} from './authorized-folders.js';
import { verifiedLocalPath } from '../../../infra/local-path-policy.js';

// 引号内按原文取整条路径。裸路径必须有独立起点，不从网址、相对路径或 ../ 中间截取斜杠。
const MESSAGE_PART =
  /"([^"\r\n]*)"|'([^'\r\n]*)'|`([^`\r\n]*)`|“([^”\r\n]*)”|‘([^’\r\n]*)’|[^"'`“”‘’\r\n，。；！？、,;]+/gu;
const PATH_START =
  /(?:^\s*\p{Script=Han}*|[\s：:（(【[《「『])((?:~\/|\/(?!\/)|[a-z]:[\\/])\S*)/giu;
const ABSOLUTE = /^(?:~\/|\/(?!\/)|[a-z]:[\\/])/iu;

/** 只做词法提取，外来平台的盘符也保留原样；任何候选在授权前仍须本机文件系统核验。 */
export function* messagePathCandidates(text: string) {
  for (const part of text.matchAll(MESSAGE_PART)) {
    const quoted = part.slice(1).find((value) => value !== undefined);
    if (quoted !== undefined) {
      if (ABSOLUTE.test(quoted)) yield { raw: quoted, quoted: true };
      continue;
    }
    const phrase = part[0];
    const starts = [...phrase.matchAll(PATH_START)];
    for (const [i, match] of starts.entries()) {
      const start = match.index + match[0].length - (match[1]?.length ?? 0);
      const candidate = phrase.slice(start, starts[i + 1]?.index).trimEnd();
      yield { raw: candidate.replace(/(?<![.\\/])\.$/u, ''), quoted: false };
    }
  }
}

function tryVerified(candidate: string | undefined, kind: 'file' | 'dir') {
  if (!candidate) return undefined;
  if (kind === 'file' && !classifyLocalFile(candidate)) return undefined;
  try {
    const verified = verifiedLocalPath(candidate);
    return (kind === 'file' ? verified.stat.isFile() : verified.stat.isDirectory())
      ? verified
      : undefined;
  } catch {
    return undefined;
  }
}

function resolveMention(raw: string, quoted: boolean) {
  // 不用 join 展开 ~，否则在检查隐藏项之前就会消去 ../。
  const path = raw.startsWith('~/') ? homedir() + raw.slice(1) : raw;
  try {
    return verifiedLocalPath(path);
  } catch (error) {
    if (quoted || !(error instanceof Error && 'code' in error && error.code === 'ENOENT')) return;
    // 裸文件名后可跟空格或中英文括号说明，且路径本身可能被括在括号内。优先回退到完整文件，避免误截短目录。
    const trimmed = path.replace(/[）)】\]》」』]+$/u, '');
    const noteFile = /^(.+\.[a-z0-9]+)(?:\s+|[（(【[《「『])[^/\\]*$/iu.exec(trimmed)?.[1];
    const noteDir = /^([^\s（(【[]+)(?:\s+|[（(【[])[^./\\]*$/iu.exec(trimmed)?.[1];
    return (
      (trimmed !== path ? tryVerified(trimmed, 'file') : undefined) ??
      tryVerified(noteFile, 'file') ??
      (trimmed !== path ? tryVerified(trimmed, 'dir') : undefined) ??
      tryVerified(noteDir, 'dir')
    );
  }
}

/** 上一件素材的哈希计算可能耗时很久；每次交给宿主登记前，再核验文件没有被换成链接或目录。 */
function* pendingMediaPaths(paths: Set<string>) {
  for (const path of paths) {
    try {
      const current = verifiedLocalPath(path);
      if (current.path === path && current.stat.isFile()) yield path;
    } catch {
      // 失效的媒体不再参与本轮登记。
    }
  }
}

/** 只接收本次用户输入。目录和文稿按作品持久化，媒体仅交回宿主逐件登记，绝不授权其父目录。 */
export function authorizeUserMessagePaths(workDirectory: string, text: string) {
  const mediaPaths = new Set<string>();
  let changed = false;
  for (const { raw, quoted } of messagePathCandidates(text)) {
    try {
      const item = resolveMention(raw, quoted);
      if (!item) continue;
      const { path, stat } = item;
      if (stat.isDirectory()) {
        changed = addAuthorizedFolder(workDirectory, path).added || changed;
        continue;
      }
      const kind = classifyLocalFile(path);
      if (kind === 'document') {
        changed = addAuthorizedDocument(workDirectory, path) || changed;
      } else if (kind) mediaPaths.add(path);
    } catch {
      // 无效路径、权限不足或文件已移走时，其余点名项和原消息仍可继续处理。
    }
  }
  return { mediaPaths: pendingMediaPaths(mediaPaths), changed };
}
