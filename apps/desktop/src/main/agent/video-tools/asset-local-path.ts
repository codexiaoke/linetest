import type { AssetRecord } from '@linetest/contracts';
import { registeredMediaPath } from '../../domains/media/index.js';
import { safeExistingLocalFile } from '../../infra/local-path-policy.js';
import type { ToolContext } from './tool-context.js';

/**
 * 仅在面向本机外接 ACP 通道时，为作品已登记素材解析并核验磁盘绝对路径。
 * 归档素材沿用 workPath 防软链越界，外部素材额外排除系统与凭据敏感目录；原件缺失时静默省略。
 */
export function directorAssetLocalPath(ctx: ToolContext, asset: AssetRecord): string | undefined {
  if (!ctx.services.exposeLocalPaths) return undefined;
  try {
    return safeExistingLocalFile(registeredMediaPath(ctx.editor.repo.directory, asset));
  } catch {
    return undefined;
  }
}
