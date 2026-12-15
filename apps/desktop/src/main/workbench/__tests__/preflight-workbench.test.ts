import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { AGENT_PRESETS, type WorkbenchSnapshot } from '@linetest/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hasCompositionAssets } from '../../domains/media/index.js';
import { AppConfigStore } from '../../infra/config/config-store.js';
import * as ffmpeg from '../../infra/media/ffmpeg-bin.js';
import type { PreflightDependencies } from '../../infra/preflight/index.js';
import { WorkbenchHostController, type HostOptions } from '../workbench-controller.js';
import { profile } from './audio-wiring-helpers.js';

let root: string;
let config: AppConfigStore;
let active: WorkbenchHostController | undefined;
const manual = { type: 'run_environment_preflight' };
const probeMediaEngine = () => ({ ready: true });
const permissions = { microphone: 'granted', screenRecording: 'not_determined' } as const;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lt-host-preflight-'));
  config = new AppConfigStore(join(root, 'config'));
});

afterEach(async () => {
  try {
    await active?.close();
  } finally {
    active = undefined;
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  }
});

function start(options: HostOptions = {}) {
  active = new WorkbenchHostController({
    config,
    agentResolution: { bundledAdaptersDir: null },
    preflightProbes: { probeMediaEngine },
    ...options,
  });
  return active;
}

async function rerun(host: WorkbenchHostController) {
  await host.dispatch(manual);
  return host.getSnapshot().preflight;
}

it('宿主默认空闲，完成引导后重启仍按顺序广播四项体检', async () => {
  const idle = start();
  expect(idle.getSnapshot()).toMatchObject({
    preflight: { status: 'idle', runId: 0 },
    onboardingCompleted: false,
  });
  await idle.dispatch({ type: 'complete_onboarding' });
  expect(idle.getSnapshot().onboardingCompleted).toBe(true);
  expect(config.read().onboardingCompletedAt).toEqual(expect.any(String));
  await idle.close();

  const host = start({ enableStartupPreflight: true });
  const updates = [host.getSnapshot()];
  host.subscribe((snapshot) => {
    if (!isDeepStrictEqual(updates.at(-1)?.preflight, snapshot.preflight)) updates.push(snapshot);
  });
  await vi.waitFor(() => expect(updates.at(-1)?.preflight.status).toBe('completed'));
  expect(updates.at(-1)).toMatchObject({
    onboardingCompleted: true,
    preflight: { runId: 1, trigger: 'first_run', directorReady: false },
  });
  expect(
    updates.flatMap(({ preflight }) =>
      preflight.checks.filter((check) => check.status === 'running').map((check) => check.id),
    ),
  ).toEqual(['compute', 'media_engine', 'director', 'voice']);
  expect(updates[0]?.preflight.checks[0]?.status).toBe('running');
  expect(await rerun(host)).toMatchObject({ runId: 2, trigger: 'manual', status: 'completed' });
});

it('并发手动重跑立即中止旧轮次，不接收忽略中止信号的迟到结果', async () => {
  let finish: ((ready: boolean) => void) | undefined;
  const probeDirector = vi
    .fn<PreflightDependencies['probeDirector']>()
    .mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    )
    .mockReturnValue(false);
  const host = start({ preflightProbes: { probeMediaEngine, probeDirector } });
  const first = host.dispatch(manual);
  await vi.waitFor(() => expect(probeDirector).toHaveBeenCalledOnce());
  expect(host.getSnapshot().preflight).toMatchObject({ runId: 1, trigger: 'manual' });
  const updates: WorkbenchSnapshot[] = [];
  host.subscribe((snapshot) => updates.push(snapshot));
  const second = await rerun(host);
  await expect(first).resolves.toBeUndefined();
  expect(probeDirector.mock.calls[0]?.[0].aborted).toBe(true);
  expect(second).toMatchObject({
    status: 'completed',
    runId: 2,
    trigger: 'manual',
    directorReady: false,
  });
  const count = updates.length;
  finish?.(true);
  await setImmediate();
  expect(updates).toHaveLength(count);
  expect(updates.every(({ preflight }) => preflight.runId === 2)).toBe(true);
  expect(host.getSnapshot().preflight).toEqual(second);
});

it('关闭立即中止在途体检，未响应信号的探测器不阻塞派发或继续执行后续项', async () => {
  const probeDirector = vi.fn<PreflightDependencies['probeDirector']>(
    () => new Promise<boolean>(() => {}),
  );
  const probeVoice = vi.fn<PreflightDependencies['probeVoice']>();
  const host = start({ preflightProbes: { probeMediaEngine, probeDirector, probeVoice } });
  const pending = host.dispatch(manual);
  await vi.waitFor(() => expect(probeDirector).toHaveBeenCalledOnce());
  const closed = host.close();
  expect(probeDirector.mock.calls[0]?.[0].aborted).toBe(true);
  await expect(pending).resolves.toBeUndefined();
  await closed;
  active = undefined;
  expect(probeVoice).not.toHaveBeenCalled();
});

it('计算与声音共用隔离配置目录，缺失时只读，散落的权重和未登记目录不计为已安装', async () => {
  const host = start();
  const models = join(config.configDir, 'models');
  expect(await rerun(host)).toMatchObject({
    compute: { diskTargetPath: models },
    localModelCount: 0,
    hasSpeechConfig: false,
  });
  expect(existsSync(models)).toBe(false);
  for (const [name, ...files] of [
    ['a', 'a.onnx', 'b.onnx'],
    ['b', 'model.safetensors'],
    ['c', 'manifest.json'],
    ['d', 'config.json'],
    ['.partial', 'config.json'],
    ['empty'],
    ['other', 'readme.txt'],
    ['nested/child', 'model.onnx'],
    ['directory/manifest.json'],
  ] as const) {
    mkdirSync(join(models, name), { recursive: true });
    for (const file of files) writeFileSync(join(models, name, file), 'fixture');
  }
  writeFileSync(join(models, 'standalone.onnx'), 'fixture');
  const outside = join(root, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'model.onnx'), 'fixture');
  symlinkSync(outside, join(models, 'linked'), 'junction');
  await host.dispatch({ type: 'save_speech_profile', profile: { ...profile(), enabled: false } });
  await host.dispatch({
    type: 'save_speech_profile',
    profile: { ...profile('empty'), apiKey: '' },
  });
  expect(await rerun(host)).toMatchObject({ localModelCount: 0, hasSpeechConfig: false });
  await host.dispatch({ type: 'save_speech_profile', profile: profile() });
  expect(await rerun(host)).toMatchObject({ localModelCount: 0, hasSpeechConfig: true });
});

it('用户指定的模型库同时用于磁盘容量和模型计数', async () => {
  const modelsDirectory = join(root, 'custom');
  mkdirSync(join(modelsDirectory, 'local'), { recursive: true });
  writeFileSync(
    join(modelsDirectory, 'local', 'linetest-model.json'),
    JSON.stringify({
      id: 'local',
      directoryName: 'local',
      name: '已登记',
      architecture: 'paraformer',
      capability: 'asr',
      source: 'downloaded',
      sizeBytes: 16,
      installedAt: '2026-12-01T00:00:00Z',
      verified: true,
    }),
  );
  config.write({ ...config.read(), modelsDirectory });
  expect(await rerun(start())).toMatchObject({
    compute: { diskTargetPath: modelsDirectory },
    localModelCount: 1,
  });
});

function slowAgentDetection() {
  let resolveAgents: ((agents: typeof AGENT_PRESETS) => void) | undefined;
  const pending = new Promise<typeof AGENT_PRESETS>((resolve) => {
    resolveAgents = resolve;
  });
  return {
    detectAgents: vi.fn(() => pending),
    finish: () => resolveAgents?.(AGENT_PRESETS.slice(0, 1)),
  };
}

it('首次通道发现较慢时等待结果，重跑复用已发现的 ACP 通道', async () => {
  const { detectAgents, finish } = slowAgentDetection();
  const host = start({ enableStartupPreflight: true, detectAgents });
  await vi.waitFor(() => expect(host.getSnapshot().preflight.checks[2]?.status).toBe('running'));
  finish();
  await vi.waitFor(() => expect(host.getSnapshot().preflight.status).toBe('completed'));
  expect(host.getSnapshot().preflight.directorReady).toBe(true);
  expect((await rerun(host)).directorReady).toBe(true);
  expect(detectAgents).toHaveBeenCalledOnce();
});

it('单项超时只结束本轮等待，后台发现完成后下一轮仍能使用该通道', async () => {
  const { detectAgents, finish } = slowAgentDetection();
  const host = start({ detectAgents, preflightTimeoutMs: 30 });
  const result = await rerun(host);
  expect(result.checks[2]?.summary).toContain('超时');
  finish();
  await vi.waitFor(() => expect(host.getSnapshot().detectedAgents).toHaveLength(1));
  expect(host.getSnapshot().preflight).toEqual(result);
  expect((await rerun(host)).directorReady).toBe(true);
  expect(detectAgents).toHaveBeenCalledOnce();
});

function createBuiltinBundle() {
  const directory = join(root, 'builtin-worker');
  mkdirSync(directory);
  writeFileSync(join(directory, 'worker-entry.mjs'), '');
  writeFileSync(join(directory, 'THIRD_PARTY_NOTICES.txt'), '');
  writeFileSync(
    join(directory, 'provider-catalog.json'),
    JSON.stringify({
      piVersion: '1.9.0',
      generatedAt: '2026-12-09T20:50:41.618Z',
      providers: [
        {
          id: 'anthropic',
          name: 'Anthropic',
          group: 'international',
          keyEnv: 'ANTHROPIC_API_KEY',
          models: [
            {
              id: 'sample',
              name: '合成模型',
              supportsImages: true,
              contextWindow: 32000,
              reasoning: false,
            },
          ],
        },
      ],
    }),
  );
  return { bundledAdaptersDir: join(root, 'acp-adapters') };
}

it('无本机通道时识别随包内置导演，配置凭据与原始探测错误不进入广播', async () => {
  const host = start({
    agentResolution: createBuiltinBundle(),
    detectAgents: async () => [],
    preflightProbes: {
      probeMediaEngine,
      probeCompute: () => {
        throw new Error('private-probe');
      },
    },
  });
  const snapshots: WorkbenchSnapshot[] = [];
  host.subscribe((snapshot) => snapshots.push(snapshot));
  expect((await rerun(host)).directorReady).toBe(false);
  await host.dispatch({
    type: 'save_builtin_director',
    config: {
      provider: 'anthropic',
      model: 'sample',
      apiKey: 'fake-director-secret',
    },
  });
  await host.dispatch({
    type: 'save_speech_profile',
    profile: {
      ...profile(),
      apiKey: 'fake-speech-secret',
      accessToken: 'fake-token',
    },
  });
  const result = await rerun(host);
  expect(result.directorReady).toBe(true);
  expect(result.hasSpeechConfig).toBe(true);
  expect(result.checks[0]?.status).toBe('attention');
  expect(JSON.stringify(snapshots)).not.toMatch(
    /fake-director-secret|fake-speech-secret|fake-token|private-probe/,
  );
  await host.close();

  // 已有可用账号时不应等待本机 CLI 发现或因此超时。
  const { detectAgents, finish } = slowAgentDetection();
  const next = start({
    agentResolution: { bundledAdaptersDir: join(root, 'acp-adapters') },
    detectAgents,
    preflightTimeoutMs: 100,
  });
  expect((await rerun(next)).directorReady).toBe(true);
  finish();
  await vi.waitFor(() => expect(next.getSnapshot().detectedAgents).toHaveLength(1));
});

it('构图资产逐项检查非空常规文件，缺失或 FFmpeg 校验失败仍保留权限', async () => {
  const directory = join(root, 'composition');
  const preferred = join(root, 'ffmpeg');
  config.write({ ...config.read(), ffmpegPath: preferred });
  const find = vi.spyOn(ffmpeg, 'findVerifiedFfmpeg').mockResolvedValue({
    command: preferred,
    env: {},
    source: 'configured',
  });
  const readPermissions = vi.fn(() => permissions);
  const host = start({
    compositionAssetsDir: directory,
    probeMediaPermissions: readPermissions,
    preflightProbes: {},
  });
  const missing = await rerun(host);
  expect(missing.checks[1]?.status).toBe('unavailable');
  expect(missing.permissions).toEqual(permissions);
  expect(existsSync(directory)).toBe(false);
  expect(find).toHaveBeenCalledWith(preferred, expect.any(AbortSignal));
  await expect(hasCompositionAssets(directory, AbortSignal.abort())).rejects.toMatchObject({
    name: 'AbortError',
  });
  mkdirSync(directory);
  for (const file of [
    'rten_bg.wasm',
    'face_detection_yunet_2023mar.onnx',
    'object_detection_nanodet_2022nov.onnx',
  ]) {
    writeFileSync(join(directory, file), 'fixture');
  }
  const last = join(directory, 'inference.onnx');
  expect(await hasCompositionAssets(directory)).toBe(false);
  mkdirSync(last);
  expect(await hasCompositionAssets(directory)).toBe(false);
  rmSync(last, { recursive: true });
  writeFileSync(last, '');
  expect(await hasCompositionAssets(directory)).toBe(false);
  writeFileSync(last, 'fixture');
  expect((await rerun(host)).checks[1]?.status).toBe('ready');
  find.mockRejectedValueOnce(new Error('private-ffmpeg'));
  const failed = await rerun(host);
  expect(failed.checks[1]?.status).toBe('unavailable');
  expect(failed.permissions).toEqual(permissions);
  readPermissions.mockImplementationOnce(() => {
    throw new Error('private-permission');
  });
  const unknown = await rerun(host);
  expect(unknown.permissions).toBeUndefined();
  expect(unknown.checks[1]?.status).toBe('ready');
  expect(JSON.stringify([failed, unknown])).not.toMatch(/private-ffmpeg|private-permission/);
});
