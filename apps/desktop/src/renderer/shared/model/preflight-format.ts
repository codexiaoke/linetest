import type {
  PreflightCheckId,
  PreflightCheckItem,
  PreflightComputeInfo,
  PreflightHardwareTier,
  PreflightPermissionStatus,
  WorkbenchSnapshot,
} from '@linetest/contracts';

const tiers = {
  full: { label: '本地全量推荐', description: '适合流畅运行本地旗舰配音与离线识别模型' },
  light: { label: '本地轻量推荐', description: '适合运行轻量离线语音模型，兼顾响应速度' },
  cloud_preferred: {
    label: '优先云端服务',
    description: '当前内存或剩余空间偏紧，推荐优先使用云端服务',
  },
};

/** 档位是本机建议，不能据此更改用户选中的模型。 */
export function formatHardwareTier(tier: PreflightHardwareTier) {
  return tiers[tier];
}

function shortCpu(model: string) {
  const name = model
    .replace(/\((R|TM)\)|®|™/gi, '')
    .replace(/^\d+(?:st|nd|rd|th) Gen\s+/i, '')
    .replace(/\s+(?:CPU\b|@|with Radeon\b|\d+-Core Processor\b).*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return name.length > 32 ? name.slice(0, 31).trimEnd() + '…' : name;
}

function gigabytes(value: number) {
  return value > 0 && value < 0.1 ? '<0.1 GB' : Number(value.toFixed(1)) + ' GB';
}

/** 与主进程按 1024 进制计算的内存档位一致，未知空间不能显示为零。 */
export function formatComputeHeadline(compute: PreflightComputeInfo) {
  const { cpuModel, memoryGb, diskFreeBytes } = compute;
  const headline = shortCpu(cpuModel) + ' · ' + gigabytes(memoryGb) + ' 内存';
  return diskFreeBytes === undefined
    ? headline
    : headline + ' · 可用 ' + gigabytes(diskFreeBytes / 1024 ** 3);
}

/** 只陈述系统已知的授权状态，未询问与拒绝分开呈现。 */
export function formatPermissionStatus(status: PreflightPermissionStatus) {
  return {
    granted: '已授权',
    denied: '未授权',
    not_determined: '用时再询问',
    unknown: '按系统状态',
  }[status];
}

/** 配置过程中通道可用性会比上一次体检结果更新。 */
export function isAnyDirectorReady(snapshot: WorkbenchSnapshot) {
  return (
    snapshot.preflight.directorReady ||
    snapshot.agentAvailability.some((item) => item.status === 'ready')
  );
}

const shortTitles: Record<PreflightCheckId, string> = {
  compute: '计算与存储',
  media_engine: '音视频引擎',
  director: 'AI 导演',
  voice: '声音与模型库',
};

/** 两处摘要使用相同的状态词，声音未配置是可选项，探测失败仍保留原始提示。 */
export function formatPreflightCheck(item: PreflightCheckItem) {
  const optional =
    item.id === 'voice' && item.status === 'attention' && item.summary === '尚未配置配音服务';
  const status = optional ? 'optional' : item.status;
  const label = {
    pending: '待检查',
    running: '检查中',
    ready: '已就绪',
    attention: '需关注',
    unavailable: '不可用',
    optional: '可选',
  }[status];
  return { title: shortTitles[item.id], status, label } as const;
}
