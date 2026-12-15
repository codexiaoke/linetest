import { expect, it } from 'vitest';
import {
  AppConfigSchema,
  createEmptyLocalModelsSnapshot,
  DesktopRequestSchema,
  InstalledLocalModelSchema,
  LocalModelArchitectureSchema,
  LocalModelArchiveFormatSchema,
  LocalModelCapabilitySchema,
  LocalModelDownloadStatusSchema,
  LocalModelDownloadTaskSchema,
  LocalModelHardwareRequirementSchema,
  LocalModelsSnapshotSchema,
  LocalModelSourceFileSchema,
  LocalModelSpeakerPresetSchema,
  RecommendedLocalModelSchema,
  SPEECH_DRIVER_LABELS,
  SpeechProfileSummarySchema,
  SpeechRecognitionConfigSchema,
  SpeechRecognitionDriverSchema,
  SpeechRecognitionSummarySchema,
  WorkbenchSnapshotSchema,
  type DesktopRequest,
} from '../src/index.js';
import { emptySnapshot } from './fixtures.js';

const model = { id: 'test', name: '合成模型', capability: 'tts', architecture: 'kokoro' };
const speaker = { id: 'a', label: '甲', gender: 'female', language: 'zh', sampleId: 'demo' };
const file = { relativePath: 'voices/a.bin', mirrors: ['https://mirror.test/a'] };
const hardware = { minMemoryGb: 1.5, minDiskBytes: 100 };
const recommended = {
  ...model,
  summary: '合成测试用',
  licenseSpdx: 'MIT',
  licenseUrl: 'https://example.test/license',
  upstreamRepoUrl: 'https://example.test/repo',
  estimatedBytes: 80,
  recommendedTiers: ['light', 'full'],
  hardware,
  files: [file],
};
const installed = {
  ...model,
  source: 'downloaded',
  directoryName: 'test',
  installedAt: '2026-01-01T00:00:00Z',
  sizeBytes: 80,
  verified: true,
};
const task = { modelId: model.id, status: 'downloading', receivedBytes: 22 };

it('推荐目录复用体检档位，完整声明模型能力、架构、文件及音色', () => {
  expect(LocalModelCapabilitySchema.options).toEqual(['asr', 'tts']);
  expect(LocalModelArchitectureSchema.options).toEqual([
    'paraformer',
    'sensevoice',
    'kokoro',
    'matcha',
    'zipvoice',
    'qwen3_tts_mlx',
  ]);
  expect(LocalModelArchiveFormatSchema.options).toEqual(['none', 'tar.bz2', 'tar.gz', 'zip']);
  expect(RecommendedLocalModelSchema.parse(recommended)).toEqual({
    ...recommended,
    hardware: { ...hardware, appleSiliconOnly: false },
    supportsCloning: false,
    speakers: [],
    files: [{ ...file, archiveFormat: 'none' }],
  });
  expect(LocalModelSpeakerPresetSchema.parse(speaker)).toEqual(speaker);
  expect(LocalModelSpeakerPresetSchema.safeParse({ ...speaker, sampleId: '' }).success).toBe(false);
  expect(
    LocalModelHardwareRequirementSchema.safeParse({ ...hardware, minMemoryGb: 0 }).success,
  ).toBe(false);
  for (const fields of [
    { files: [] },
    { recommendedTiers: [] },
    { recommendedTiers: ['other'] },
    { licenseUrl: 'http://example.test' },
    { upstreamRepoUrl: 'https://name:pw@example.test' },
    { estimatedBytes: 0 },
    { speakers: [{ ...speaker, token: 'key' }] },
  ])
    expect(RecommendedLocalModelSchema.safeParse({ ...recommended, ...fields }).success).toBe(
      false,
    );
});

it('模型源只接受可移植相对路径、非空安全镜像和完整文件指纹', () => {
  const archive = { ...file, sizeBytes: 80, sha256: 'a'.repeat(64), archiveFormat: 'tar.gz' };
  expect(LocalModelSourceFileSchema.parse(archive)).toEqual(archive);
  for (const relativePath of [
    '',
    '..',
    '../test',
    'a/../test',
    'a/..\\test',
    '/abs',
    'C:/abs',
    'C:\\abs',
    '\\\\server\\test',
    'a\u0000b',
    'a//b',
  ])
    expect(LocalModelSourceFileSchema.safeParse({ ...file, relativePath }).success).toBe(false);
  for (const fields of [
    { mirrors: [] },
    { mirrors: ['http://mirror.test'] },
    { mirrors: [...file.mirrors, 'https://me:secret@mirror.test'] },
    { sha256: 'short' },
    { sizeBytes: -1 },
    { apiKey: 'secret' },
  ])
    expect(LocalModelSourceFileSchema.safeParse({ ...file, ...fields }).success).toBe(false);
});

it('任务状态和计数可独立更新，快照只接收严格的已装摘要与任务', () => {
  expect(LocalModelDownloadStatusSchema.options).toEqual([
    'queued',
    'downloading',
    'verifying',
    'extracting',
    'paused',
    'completed',
    'failed',
    'cancelled',
  ]);
  expect(LocalModelDownloadTaskSchema.parse(task)).toEqual({ ...task, mirrorIndex: 0 });
  for (const fields of [
    { status: 'done' },
    { receivedBytes: -1 },
    { speedBytesPerSec: -1 },
    { mirrorIndex: -1 },
    { totalBytes: 0 },
    { token: 'secret' },
  ])
    expect(LocalModelDownloadTaskSchema.safeParse({ ...task, ...fields }).success).toBe(false);
  expect(InstalledLocalModelSchema.parse(installed)).toEqual({
    ...installed,
    supportsCloning: false,
    speakers: [],
  });
  const localModels = {
    modelsDirectory: '/models',
    runtimeAvailable: true,
    runtimeVersion: '1',
    installed: [{ ...installed, source: 'imported', supportsCloning: true, speakers: [speaker] }],
    downloads: [{ ...task, totalBytes: 80, speedBytesPerSec: 1, mirrorIndex: 1 }],
  };
  expect(WorkbenchSnapshotSchema.parse({ ...emptySnapshot, localModels }).localModels).toEqual(
    localModels,
  );
  for (const fields of [
    { apiKey: 'secret' },
    { files: [file] },
    { directoryName: '/private/path' },
    { speakers: [{ ...speaker, samplePath: '/private/path' }] },
    { installedAt: 'today' },
  ])
    expect(
      LocalModelsSnapshotSchema.safeParse({ installed: [{ ...installed, ...fields }] }).success,
    ).toBe(false);
  expect(LocalModelsSnapshotSchema.safeParse({ ...localModels, apiKey: 'secret' }).success).toBe(
    false,
  );
});

it('工厂与旧工作台快照分别创建空数组，冻结不影响其他实例', () => {
  const first = createEmptyLocalModelsSnapshot();
  const second = createEmptyLocalModelsSnapshot();
  expect(first).toEqual({
    modelsDirectory: '',
    runtimeAvailable: false,
    installed: [],
    downloads: [],
  });
  expect(first).not.toBe(second);
  expect(first.downloads).not.toBe(second.downloads);
  expect(first.installed).not.toBe(second.installed);
  const snapshot = WorkbenchSnapshotSchema.parse(emptySnapshot).localModels;
  expect(snapshot).toEqual(first);
  expect(Object.isFrozen(snapshot.installed)).toBe(true);
  expect(snapshot.downloads).not.toBe(
    WorkbenchSnapshotSchema.parse(emptySnapshot).localModels.downloads,
  );
  expect(Object.isFrozen(first.installed)).toBe(false);
});

it('离线配音和识别配置可引用模型，摘要拒绝参考路径和私有参数', () => {
  const profile = { id: 'voice', name: '配音', driver: 'local_model', localModelId: model.id };
  const extra = { reference: '/private/sample.wav' };
  const config = AppConfigSchema.parse({
    speechProfiles: [{ ...profile, extra }],
    speechRecognition: { driver: 'local_model' },
  });
  expect(config.speechProfiles[0]).toMatchObject({ ...profile, extra });
  expect(SPEECH_DRIVER_LABELS.local_model).toBe('本地离线配音');
  expect(config.speechRecognition).toEqual({
    driver: 'local_model',
    modelId: '',
    language: 'auto',
  });
  expect(SpeechRecognitionDriverSchema.options).toEqual(['openai_plugin', 'mcp', 'local_model']);
  const summary = {
    ...profile,
    enabled: true,
    configured: false,
    hasSecret: false,
    supportsTimestamps: false,
  };
  expect(SpeechProfileSummarySchema.parse(summary)).toEqual(summary);
  expect(SpeechProfileSummarySchema.safeParse({ ...summary, extra }).success).toBe(false);
  const asr = { driver: 'local_model', modelId: model.id, language: 'zh' };
  expect(SpeechRecognitionConfigSchema.parse(asr)).toEqual(asr);
  expect(SpeechRecognitionConfigSchema.safeParse({ ...asr, command: 'node' }).success).toBe(false);
  const asrSummary = { driver: 'local_model', configured: false, localModelId: model.id };
  expect(SpeechRecognitionSummarySchema.parse(asrSummary)).toMatchObject(asrSummary);
  expect(
    SpeechRecognitionSummarySchema.safeParse({ ...asrSummary, apiKey: 'secret' }).success,
  ).toBe(false);
  const save = { type: 'save_speech_recognition', config: asr };
  expect(DesktopRequestSchema.parse(save)).toEqual(save);
  const cloud = { apiKey: 'secret', baseUrl: '', asrModel: '' };
  expect(DesktopRequestSchema.safeParse({ ...save, cloud }).success).toBe(false);
});

it('下载须明确同意许可，复用凭据只传授权标识，目录选择默认迁移', () => {
  const download = { type: 'download_local_model', modelId: model.id } as const;
  const reuse = { type: 'reuse_provider_key_for_speech', providerAccountId: 'account' } as const;
  const choose = { type: 'choose_models_directory' } satisfies DesktopRequest;
  expect(DesktopRequestSchema.parse(choose)).toEqual({ ...choose, migrateExisting: true });
  const requests = [
    { ...download, acceptedLicense: true },
    { type: 'pause_local_model_download', modelId: model.id },
    { type: 'cancel_local_model_download', modelId: model.id },
    { type: 'delete_local_model', modelId: model.id },
    { type: 'import_local_model_directory' },
    { type: 'import_local_model_directory', capability: 'asr' },
    { ...choose, migrateExisting: false },
    { ...reuse, target: 'asr' },
    { ...reuse, target: 'tts', profileId: 'profile' },
  ] satisfies DesktopRequest[];
  for (const request of requests) {
    expect(DesktopRequestSchema.parse(request)).toEqual(request);
    expect(DesktopRequestSchema.safeParse({ ...request, apiKey: 'secret' }).success).toBe(false);
  }
  for (const request of [
    download,
    { ...download, acceptedLicense: false },
    { ...download, acceptedLicense: 'true' },
    { ...reuse, target: 'other' },
    { type: 'import_local_model_directory', directory: '/models/test' },
    { type: 'import_local_model_directory', directory: '../test' },
  ])
    expect(DesktopRequestSchema.safeParse(request).success).toBe(false);
});
