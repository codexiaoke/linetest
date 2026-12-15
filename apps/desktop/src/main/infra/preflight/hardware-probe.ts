import { statfs } from 'node:fs/promises';
import { arch, cpus, platform, totalmem } from 'node:os';
import { dirname } from 'node:path';
import type { PreflightComputeInfo, PreflightHardwareTier } from '@linetest/contracts';

const GIB = 1024 ** 3;

/** 内存或空间不足时优先云端。查不到磁盘容量不等于磁盘已满。 */
export function deriveHardwareTier({
  isAppleSilicon,
  memoryGb,
  diskFreeBytes,
}: Pick<
  PreflightComputeInfo,
  'isAppleSilicon' | 'memoryGb' | 'diskFreeBytes'
>): PreflightHardwareTier {
  if (memoryGb < 8 || (diskFreeBytes !== undefined && diskFreeBytes < 2 * GIB)) {
    return 'cloud_preferred';
  }
  if (
    (isAppleSilicon || memoryGb >= 16) &&
    (diskFreeBytes === undefined || diskFreeBytes >= 4 * GIB)
  ) {
    return 'full';
  }
  return 'light';
}

/** 仅对不存在的目录逐级向上查询，权限或设备错误不能借用上级挂载点的空间。 */
async function diskSpace(target: string, signal?: AbortSignal): Promise<number | undefined> {
  let candidate = target;
  while (!signal?.aborted) {
    try {
      const { bavail, bsize } = await statfs(candidate);
      const available = bavail * bsize;
      return Number.isSafeInteger(available) && available >= 0 ? available : undefined;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) return;
      const parent = dirname(candidate);
      if (parent === candidate) return;
      candidate = parent;
    }
  }
}

/** 只读检查目标磁盘，不创建目录；快照保留用户选定的实际目标。 */
export async function probeHardware(
  diskTargetPath: string,
  signal?: AbortSignal,
): Promise<PreflightComputeInfo> {
  signal?.throwIfAborted();
  const diskFreeBytes = await diskSpace(diskTargetPath, signal);
  signal?.throwIfAborted();
  const processors = cpus();
  const system = platform();
  const architecture = arch();
  const isAppleSilicon = system === 'darwin' && architecture === 'arm64';
  const memoryGb = totalmem() / GIB;
  return {
    platform: system,
    arch: architecture,
    cpuModel: processors[0]?.model.trim() || architecture,
    cpuCores: Math.max(1, processors.length),
    memoryGb,
    diskFreeBytes,
    diskTargetPath,
    isAppleSilicon,
    recommendedTier: deriveHardwareTier({ isAppleSilicon, memoryGb, diskFreeBytes }),
  };
}
