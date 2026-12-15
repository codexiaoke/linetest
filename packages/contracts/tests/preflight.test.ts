import { expect, it } from 'vitest';
import {
  AppConfigSchema,
  createIdlePreflightState,
  DesktopRequestSchema,
  EnvironmentPreflightStateSchema,
  SpeechDriverKindSchema,
  WorkbenchSnapshotSchema,
} from '../src/index.js';
import { emptySnapshot } from './fixtures.js';

it('首次快照默认四项待检，多个快照和新体检互不共享进度', () => {
  const initial = createIdlePreflightState();
  expect(initial).toEqual({
    status: 'idle',
    runId: 0,
    trigger: 'first_run',
    checks: [
      { id: 'compute', title: '计算与存储', status: 'pending', summary: '' },
      { id: 'media_engine', title: '音视频与构图引擎', status: 'pending', summary: '' },
      { id: 'director', title: 'AI 导演通道', status: 'pending', summary: '' },
      { id: 'voice', title: '声音与模型库', status: 'pending', summary: '' },
    ],
    directorReady: false,
    localModelCount: 0,
    hasSpeechConfig: false,
  });
  const first = WorkbenchSnapshotSchema.parse(emptySnapshot);
  const next = WorkbenchSnapshotSchema.parse(emptySnapshot);
  expect(first).toMatchObject({ preflight: initial, onboardingCompleted: false });
  expect(first.preflight.checks[0]).not.toBe(next.preflight.checks[0]);
  expect(Object.isFrozen(first.preflight.checks)).toBe(true);
  expect(createIdlePreflightState().checks[0]).not.toBe(initial.checks[0]);
});

it('体检结果校验硬件、权限和单项耗时，拒绝多余字段或不合法的结果', () => {
  const compute = {
    platform: 'darwin',
    arch: 'arm64',
    cpuCores: 8,
    cpuModel: '测试芯片',
    memoryGb: 16,
    diskTargetPath: '/models',
    recommendedTier: 'full',
    isAppleSilicon: true,
  };
  const result = {
    ...createIdlePreflightState(),
    status: 'completed',
    trigger: 'manual',
    runId: 3,
    startedAt: '2026-12-15T10:00:00Z',
    completedAt: '2026-12-15T10:00:01Z',
    compute,
    permissions: { microphone: 'not_determined', screenRecording: 'granted' },
    directorReady: true,
    localModelCount: 1,
    hasSpeechConfig: true,
  };
  expect(EnvironmentPreflightStateSchema.parse(result)).toEqual(result);
  expect(
    WorkbenchSnapshotSchema.parse({
      ...emptySnapshot,
      preflight: result,
      onboardingCompleted: true,
    }),
  ).toMatchObject({ preflight: result, onboardingCompleted: true });
  for (const invalid of [
    { apiKey: 'secret' },
    { compute: { ...compute, apiKey: 'secret' } },
    { compute: { ...compute, diskFreeBytes: -1 } },
    { compute: { ...compute, memoryGb: 0 } },
    { permissions: { ...result.permissions, microphone: 'prompt' } },
    { checks: [{ ...result.checks[0], elapsedMs: -1 }] },
    { runId: -1 },
    { localModelCount: 0.5 },
    { completedAt: 'invalid' },
  ])
    expect(EnvironmentPreflightStateSchema.safeParse({ ...result, ...invalid }).success).toBe(
      false,
    );
});

it.each(['run_environment_preflight', 'complete_onboarding'])('%s 只接受无参数请求', (type) => {
  expect(DesktopRequestSchema.parse({ type })).toEqual({ type });
  expect(DesktopRequestSchema.safeParse({ type, runId: 1 }).success).toBe(false);
});

it('旧配置允许缺省引导时间和模型目录，新值必须是 ISO 时间和绝对路径', () => {
  const defaults = AppConfigSchema.parse({});
  expect(defaults.onboardingCompletedAt).toBeUndefined();
  expect(defaults.modelsDirectory).toBeUndefined();
  const config = { onboardingCompletedAt: '2026-12-15T10:00:00Z', modelsDirectory: '/models' };
  expect(AppConfigSchema.parse(config)).toMatchObject(config);
  expect(AppConfigSchema.safeParse({ onboardingCompletedAt: '昨天' }).success).toBe(false);
  expect(AppConfigSchema.safeParse({ modelsDirectory: 'models' }).success).toBe(false);
});

it('退役驱动不能通过新配置或设置请求重新启用', () => {
  const profile = { id: 'old', name: '旧版配音', driver: 'system_say' };
  expect(SpeechDriverKindSchema.safeParse(profile.driver).success).toBe(false);
  expect(AppConfigSchema.safeParse({ speechProfiles: [profile] }).success).toBe(false);
  expect(DesktopRequestSchema.safeParse({ type: 'save_speech_profile', profile }).success).toBe(
    false,
  );
});
