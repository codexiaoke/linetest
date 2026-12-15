import { z } from 'zod';
import { SafeHttpsUrlSchema } from '../agent/config.js';
import { PreflightHardwareTierSchema } from '../preflight/environment-preflight.js';
import { IdSchema, SafeRelativeDirSchema } from '../shared/fields.js';

/** 能力决定模型可供识别或配音使用，架构决定加载方式。 */
export const LocalModelCapabilitySchema = z.enum(['asr', 'tts']);
export const LocalModelArchitectureSchema = z.enum([
  'paraformer',
  'sensevoice',
  'kokoro',
  'matcha',
  'zipvoice',
  'qwen3_tts_mlx',
]);
/** 解包方式由目录声明，不能从镜像地址推断。 */
export const LocalModelArchiveFormatSchema = z.enum(['none', 'tar.bz2', 'tar.gz', 'zip']);

/** 磁盘要求含解包空间，可能大于下载体积。 */
export const LocalModelHardwareRequirementSchema = z.strictObject({
  minMemoryGb: z.number().positive(),
  minDiskBytes: z.int().nonnegative(),
  appleSiliconOnly: z.boolean().default(false),
});

/** 试听样本只使用公开标识，克隆参考音频路径留在主进程。 */
export const LocalModelSpeakerPresetSchema = z.strictObject({
  id: z.string().min(1),
  label: z.string().min(1),
  gender: z.enum(['female', 'male', 'neutral']).optional(),
  language: z.string().min(1).optional(),
  sampleId: z.string().min(1).optional(),
});

/** 镜像必须提供同一份文件。路径逐段检查，主进程落盘前仍须核对真实目录。 */
export const LocalModelSourceFileSchema = z.strictObject({
  relativePath: z
    .string()
    .min(1)
    .refine(
      (path) => path.split('/').every((part) => SafeRelativeDirSchema.safeParse(part).success),
      '模型文件须使用安全的相对路径',
    ),
  sizeBytes: z.int().positive().optional(),
  sha256: z.hash('sha256').optional(),
  archiveFormat: LocalModelArchiveFormatSchema.default('none'),
  mirrors: z.array(SafeHttpsUrlSchema).min(1),
});

const modelFields = {
  id: IdSchema,
  name: z.string().min(1),
  capability: LocalModelCapabilitySchema,
  architecture: LocalModelArchitectureSchema,
  supportsCloning: z.boolean().default(false),
  speakers: z.array(LocalModelSpeakerPresetSchema).default([]),
};

/** 推荐目录保留上游许可和来源，用户同意许可后才可请求下载。 */
export const RecommendedLocalModelSchema = z.strictObject({
  ...modelFields,
  summary: z.string().min(1),
  licenseSpdx: z.string().min(1),
  licenseUrl: SafeHttpsUrlSchema,
  upstreamRepoUrl: SafeHttpsUrlSchema,
  estimatedBytes: z.int().positive(),
  recommendedTiers: z.array(PreflightHardwareTierSchema).min(1),
  hardware: LocalModelHardwareRequirementSchema,
  files: z.array(LocalModelSourceFileSchema).min(1),
});

/** 已装摘要只公开模型库下的目录名，下载地址、凭据和导入源路径不得进入快照。 */
export const InstalledLocalModelSchema = z.strictObject({
  ...modelFields,
  source: z.enum(['downloaded', 'imported']),
  directoryName: SafeRelativeDirSchema,
  installedAt: z.iso.datetime(),
  sizeBytes: z.int().nonnegative(),
  verified: z.boolean(),
});

/** 暂停保留续传数据，取消清理暂存文件，下载结束后仍可能需要校验与解包。 */
export const LocalModelDownloadStatusSchema = z.enum([
  'queued',
  'downloading',
  'verifying',
  'extracting',
  'paused',
  'completed',
  'failed',
  'cancelled',
]);

/** 镜像只公开序号，错误只传宿主生成的安全说明。 */
export const LocalModelDownloadTaskSchema = z.strictObject({
  modelId: IdSchema,
  status: LocalModelDownloadStatusSchema,
  receivedBytes: z.int().nonnegative(),
  totalBytes: z.int().positive().optional(),
  mirrorIndex: z.int().nonnegative().default(0),
  speedBytesPerSec: z.int().nonnegative().optional(),
  error: z.string().optional(),
});

/** 运行时可用性与已装模型独立，磁盘上存在模型并不保证可用。 */
export const LocalModelsSnapshotSchema = z.strictObject({
  modelsDirectory: z.string().default(''),
  runtimeAvailable: z.boolean().default(false),
  runtimeVersion: z.string().optional(),
  installed: z.array(InstalledLocalModelSchema).default([]),
  downloads: z.array(LocalModelDownloadTaskSchema).default([]),
});

/** 下列公开类型均从对应的校验契约推导，包含缺省值。 */
export type LocalModelCapability = z.infer<typeof LocalModelCapabilitySchema>;
export type LocalModelArchitecture = z.infer<typeof LocalModelArchitectureSchema>;
export type LocalModelArchiveFormat = z.infer<typeof LocalModelArchiveFormatSchema>;
export type LocalModelHardwareRequirement = z.infer<typeof LocalModelHardwareRequirementSchema>;
export type LocalModelSpeakerPreset = z.infer<typeof LocalModelSpeakerPresetSchema>;
export type LocalModelSourceFile = z.infer<typeof LocalModelSourceFileSchema>;
export type RecommendedLocalModel = z.infer<typeof RecommendedLocalModelSchema>;
export type InstalledLocalModel = z.infer<typeof InstalledLocalModelSchema>;
export type LocalModelDownloadStatus = z.infer<typeof LocalModelDownloadStatusSchema>;
export type LocalModelDownloadTask = z.infer<typeof LocalModelDownloadTaskSchema>;
export type LocalModelsSnapshot = z.infer<typeof LocalModelsSnapshotSchema>;

/** 每次解析独立的空快照，避免旧快照冻结或修改新快照的列表。 */
export function createEmptyLocalModelsSnapshot(): LocalModelsSnapshot {
  return LocalModelsSnapshotSchema.parse({});
}
