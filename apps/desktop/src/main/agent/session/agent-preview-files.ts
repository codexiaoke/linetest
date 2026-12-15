import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { workPath } from '../../infra/acp-policy.js';
import { createFileAtomic } from '../../infra/atomic-fs.js';

/** 供智能体只读审看的临时预览目录，位于作品沙箱内且由 AcpPolicy 禁止写入。 */
export const AGENT_PREVIEW_DIR = '.linetest/agent-preview';
/** 自动保留最近 N 份临时预览文件，避免长会话撑占磁盘。 */
export const MAX_AGENT_PREVIEW_FILES = 12;

/** 清理超出保留上限的旧临时预览文件（按修改时间保留最新文件）。 */
export function pruneAgentPreviews(workDirectory: string, maxKeep = MAX_AGENT_PREVIEW_FILES): void {
  let dir: string;
  try {
    dir = workPath(workDirectory, AGENT_PREVIEW_DIR);
  } catch {
    return;
  }
  let entries: { path: string; mtimeMs: number }[];
  try {
    entries = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
      .map((entry) => {
        const full = join(dir, entry.name);
        return { path: full, mtimeMs: statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
  } catch {
    return;
  }
  for (const stale of entries.slice(Math.max(0, maxKeep))) {
    rmSync(stale.path, { force: true });
  }
}

/** 将动态胶片大图原子写入作品内 `.linetest/agent-preview/` 并返回相对路径。 */
export function writeAgentPreviewImage(
  workDirectory: string,
  prefix: string,
  image: { mimeType: 'image/png' | 'image/jpeg'; data: string },
): string {
  const dir = workPath(workDirectory, AGENT_PREVIEW_DIR);
  mkdirSync(dir, { recursive: true });
  const ext = image.mimeType === 'image/jpeg' ? 'jpg' : 'png';
  const fileName = `${prefix}-${Date.now()}-${randomUUID().slice(0, 6)}.${ext}`;
  const relativePath = `${AGENT_PREVIEW_DIR}/${fileName}`;
  const fullPath = workPath(workDirectory, relativePath);
  createFileAtomic(fullPath, Buffer.from(image.data, 'base64'));
  pruneAgentPreviews(workDirectory);
  return relativePath;
}

/** 为临时预览 MP4 分配作品内安全路径，并预先清理超额旧文件。 */
export function allocateAgentPreviewMp4(
  workDirectory: string,
  prefix = 'preview',
): { relativePath: string; fullPath: string } {
  const dir = workPath(workDirectory, AGENT_PREVIEW_DIR);
  mkdirSync(dir, { recursive: true });
  pruneAgentPreviews(workDirectory, MAX_AGENT_PREVIEW_FILES - 1);
  const fileName = `${prefix}-${Date.now()}-${randomUUID().slice(0, 6)}.mp4`;
  const relativePath = `${AGENT_PREVIEW_DIR}/${fileName}`;
  return { relativePath, fullPath: workPath(workDirectory, relativePath) };
}
