import { z } from 'zod';

/** 体检项使用固定标识，便于工作台逐项更新进度。 */
export const PreflightCheckIdSchema = z.enum(['compute', 'media_engine', 'director', 'voice']);
/** 无法确认的项目可提示关注，不阻止其他探测完成。 */
export const PreflightCheckStatusSchema = z.enum([
  'pending',
  'running',
  'ready',
  'attention',
  'unavailable',
]);
/** 硬件档位只用于推荐模型，不修改用户已有的服务选择。 */
export const PreflightHardwareTierSchema = z.enum(['full', 'light', 'cloud_preferred']);
/** 未询问用户和平台无法读取授权状态须区分，体检不能代替用户授权。 */
export const PreflightPermissionStatusSchema = z.enum([
  'granted',
  'denied',
  'not_determined',
  'unknown',
]);

/** 目标目录尚未创建时仍保留原目标路径，磁盘空间允许无法确定。 */
export const PreflightComputeInfoSchema = z.strictObject({
  platform: z.string().min(1),
  arch: z.string().min(1),
  cpuModel: z.string().min(1),
  cpuCores: z.int().positive(),
  memoryGb: z.number().positive(),
  diskFreeBytes: z.int().nonnegative().optional(),
  diskTargetPath: z.string().min(1),
  recommendedTier: PreflightHardwareTierSchema,
  isAppleSilicon: z.boolean(),
});

/** 仅公开本机权限的当前状态。 */
export const PreflightPermissionsSchema = z.strictObject({
  microphone: PreflightPermissionStatusSchema,
  screenRecording: PreflightPermissionStatusSchema,
});

/** 单项说明只使用宿主生成的公开文本，不能包含探测器原始错误。 */
export const PreflightCheckItemSchema = z.strictObject({
  id: PreflightCheckIdSchema,
  status: PreflightCheckStatusSchema,
  title: z.string().min(1),
  summary: z.string(),
  detail: z.string().optional(),
  elapsedMs: z.int().nonnegative().optional(),
});

/** runId 区分重跑与迟到的进度。服务只公开就绪状态和数量，配置与凭据留在主进程。 */
export const EnvironmentPreflightStateSchema = z.strictObject({
  status: z.enum(['idle', 'running', 'completed']),
  runId: z.int().nonnegative(),
  trigger: z.enum(['first_run', 'manual']),
  startedAt: z.iso.datetime().optional(),
  completedAt: z.iso.datetime().optional(),
  checks: z.array(PreflightCheckItemSchema),
  compute: PreflightComputeInfoSchema.optional(),
  permissions: PreflightPermissionsSchema.optional(),
  directorReady: z.boolean(),
  localModelCount: z.int().nonnegative(),
  hasSpeechConfig: z.boolean(),
});

/** 下列类型均从同一组跨进程契约推导。 */
export type PreflightCheckId = z.infer<typeof PreflightCheckIdSchema>;
export type PreflightCheckStatus = z.infer<typeof PreflightCheckStatusSchema>;
export type PreflightHardwareTier = z.infer<typeof PreflightHardwareTierSchema>;
export type PreflightPermissionStatus = z.infer<typeof PreflightPermissionStatusSchema>;
export type PreflightComputeInfo = z.infer<typeof PreflightComputeInfoSchema>;
export type PreflightPermissions = z.infer<typeof PreflightPermissionsSchema>;
export type PreflightCheckItem = z.infer<typeof PreflightCheckItemSchema>;
export type EnvironmentPreflightState = z.infer<typeof EnvironmentPreflightStateSchema>;

const checkTitles = {
  compute: '计算与存储',
  media_engine: '音视频与构图引擎',
  director: 'AI 导演通道',
  voice: '声音与模型库',
} satisfies Record<PreflightCheckId, string>;

/** 每次构造独立的初始状态，避免快照冻结或前一轮结果污染下次体检。 */
export function createIdlePreflightState(): EnvironmentPreflightState {
  return {
    status: 'idle',
    runId: 0,
    trigger: 'first_run',
    checks: PreflightCheckIdSchema.options.map((id) => ({
      id,
      title: checkTitles[id],
      status: 'pending',
      summary: '',
    })),
    directorReady: false,
    localModelCount: 0,
    hasSpeechConfig: false,
  };
}
