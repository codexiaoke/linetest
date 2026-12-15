import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import {
  EnvironmentPreflightStateSchema,
  PreflightComputeInfoSchema,
  type EnvironmentPreflightState,
  type PreflightComputeInfo,
} from '@linetest/contracts';
import { AppConfigStore } from '../config/config-store.js';
import {
  deriveHardwareTier,
  probeHardware,
  runEnvironmentPreflight,
  type PreflightDependencies,
} from '../preflight/index.js';
import { WorkbenchHostController } from '../../workbench/workbench-controller.js';

const GIB = 1024 ** 3;
const compute: PreflightComputeInfo = {
  platform: 'darwin',
  arch: 'arm64',
  cpuModel: '测试芯片',
  cpuCores: 8,
  memoryGb: 16,
  diskFreeBytes: 4 * GIB,
  diskTargetPath: '/models',
  recommendedTier: 'full',
  isAppleSilicon: true,
};
const permissions = { microphone: 'denied', screenRecording: 'not_determined' } as const;
const deps: PreflightDependencies = {
  probeCompute: () => compute,
  probeMediaEngine: () => ({ ready: true, permissions }),
  probeDirector: () => true,
  probeVoice: () => ({ localModelCount: 3, hasSpeechConfig: true }),
};
const options = { runId: 7, trigger: 'manual' } as const;

function temporaryDirectory() {
  const directory = mkdtempSync(join(tmpdir(), 'lt-preflight-'));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  [true, 16, 4 * GIB, 'full'],
  [true, 16, undefined, 'full'],
  [false, 16, 4 * GIB, 'full'],
  [false, 16, undefined, 'full'],
  [true, 8, 4 * GIB, 'light'],
  [true, 8, undefined, 'light'],
  [false, 8, 6 * GIB, 'light'],
  [false, 16, 4 * GIB - 1, 'light'],
  [true, 16, 2 * GIB, 'light'],
  [false, 8, 2 * GIB - 1, 'cloud_preferred'],
  [true, 32, 0, 'cloud_preferred'],
  [true, 7.9, 8 * GIB, 'cloud_preferred'],
  [false, 4, undefined, 'cloud_preferred'],
] as const)(
  'Apple Silicon %s、内存 %s GiB、可用空间 %s 字节推荐 %s',
  (isAppleSilicon, memoryGb, diskFreeBytes, expected) => {
    expect(deriveHardwareTier({ isAppleSilicon, memoryGb, diskFreeBytes })).toBe(expected);
  },
);

it('目标目录缺失时从已存在的父目录读取空间，不创建目录或替换目标路径', async () => {
  const target = join(temporaryDirectory(), 'missing', 'models');
  const result = PreflightComputeInfoSchema.parse(await probeHardware(target));
  expect(result.diskTargetPath).toBe(target);
  expect(result.diskFreeBytes).toBeGreaterThanOrEqual(0);
  expect(result.isAppleSilicon).toBe(process.platform === 'darwin' && process.arch === 'arm64');
  expect(existsSync(target)).toBe(false);
});

it('statfs 参数错误降级为空间未知，不借用上层磁盘空间', async () => {
  const result = await probeHardware(join(temporaryDirectory(), 'bad\0path'));
  expect(result.diskFreeBytes).toBeUndefined();
});

it('四项按顺序流式更新，历史快照不变且所有状态均可经窄桥校验', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const updates: EnvironmentPreflightState[] = [];
  const final = await runEnvironmentPreflight(deps, {
    ...options,
    onUpdate: (state) => updates.push(state),
  });
  expect(fetch).not.toHaveBeenCalled();
  expect(final).toMatchObject({
    ...options,
    status: 'completed',
    compute,
    permissions,
    directorReady: true,
    hasSpeechConfig: true,
    localModelCount: 3,
    startedAt: expect.any(String),
    completedAt: expect.any(String),
  });
  expect(final.checks.map((item) => item.status)).toEqual(['ready', 'ready', 'ready', 'ready']);
  expect(updates.at(-1)).toEqual(final);
  for (const state of updates) expect(EnvironmentPreflightStateSchema.parse(state)).toEqual(state);
  for (const [index, item] of final.checks.entries()) {
    expect(updates[index * 2]?.checks[index]?.status).toBe('running');
    expect(updates[index * 2 + 1]?.checks[index]).toEqual(item);
    expect(item.elapsedMs).toBeGreaterThanOrEqual(0);
  }
  expect(updates[0]?.checks.slice(1).map((item) => item.status)).toEqual([
    'pending',
    'pending',
    'pending',
  ]);
  expect(updates[0]?.compute).toBeUndefined();
  expect(updates[0]?.directorReady).toBe(false);
});

it.each([undefined, 12])('单项硬超时为 %s 毫秒，迟到结果不覆盖后续成功项', async (timeoutMs) => {
  vi.useFakeTimers();
  const onUpdate = vi.fn();
  let finish: ((value: boolean) => void) | undefined;
  const probeDirector = vi.fn<PreflightDependencies['probeDirector']>(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );
  const pending = runEnvironmentPreflight(
    { ...deps, probeDirector },
    { ...options, onUpdate, ...(timeoutMs !== undefined && { timeoutMs }) },
  );
  await vi.advanceTimersByTimeAsync((timeoutMs ?? 1500) - 1);
  expect(probeDirector.mock.calls[0]?.[0].aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  const result = await pending;
  expect(probeDirector.mock.calls[0]?.[0].aborted).toBe(true);
  expect(result.checks[2]).toMatchObject({
    status: 'attention',
    summary: expect.stringContaining('超时'),
  });
  expect(result.checks[3]?.status).toBe('ready');
  expect(result.status).toBe('completed');
  const count = onUpdate.mock.calls.length;
  finish?.(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(result.directorReady).toBe(false);
  expect(onUpdate).toHaveBeenCalledTimes(count);
  expect(vi.getTimerCount()).toBe(0);
});

it('外部取消可立即中断不响应信号的探测，不触发后续检查或暴露取消原因', async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const onUpdate = vi.fn();
  const probeCompute = vi.fn<PreflightDependencies['probeCompute']>(
    () => new Promise<PreflightComputeInfo>(() => {}),
  );
  const probeMediaEngine = vi.fn(deps.probeMediaEngine);
  const pending = runEnvironmentPreflight(
    { ...deps, probeCompute, probeMediaEngine },
    { ...options, signal: controller.signal, onUpdate },
  );
  controller.abort(new Error('private-key'));
  await expect(pending).rejects.toMatchObject({ name: 'AbortError', message: '环境体检已取消' });
  expect(probeCompute.mock.calls[0]?.[0].aborted).toBe(true);
  expect(probeMediaEngine).not.toHaveBeenCalled();
  expect(onUpdate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  await expect(
    runEnvironmentPreflight(
      { ...deps, probeCompute },
      { ...options, signal: controller.signal, onUpdate },
    ),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(probeCompute).toHaveBeenCalledOnce();
  expect(onUpdate).toHaveBeenCalledOnce();
});

it('探测异常、未配置和引擎缺失分别降级，原始异常和额外字段不外传', async () => {
  const updates: EnvironmentPreflightState[] = [];
  const result = await runEnvironmentPreflight(
    {
      probeCompute: () => ({ ...compute, diskFreeBytes: undefined }),
      probeMediaEngine: () => ({ ready: false, permissions }),
      probeDirector: () => {
        throw new Error('private-key');
      },
      probeVoice: () => ({ localModelCount: 0, hasSpeechConfig: false, apiKey: 'private-key' }),
    },
    { ...options, onUpdate: (state) => updates.push(state) },
  );
  expect(result.checks.map((entry) => entry.status)).toEqual([
    'attention',
    'unavailable',
    'attention',
    'attention',
  ]);
  expect(result.permissions).toEqual(permissions);
  expect(result.status).toBe('completed');
  expect(JSON.stringify(updates)).not.toMatch(/private-key|apiKey/);
});

it('完成引导通过工作台写入首次时间，再次请求保留该记录与其他配置', async () => {
  const config = new AppConfigStore(temporaryDirectory());
  const host = new WorkbenchHostController({ config });
  try {
    const write = vi.spyOn(config, 'write');
    await host.dispatch({ type: 'complete_onboarding' });
    const initial = config.read();
    expect(initial.onboardingCompletedAt).toEqual(expect.any(String));
    await host.dispatch({ type: 'complete_onboarding' });
    expect(config.read()).toEqual(initial);
    expect(write).toHaveBeenCalledOnce();
  } finally {
    await host.close();
  }
});
