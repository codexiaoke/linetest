import { addAbortListener } from 'node:events';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { EnvironmentPreflightState } from '@linetest/contracts';
import { hasCompositionAssets } from '../domains/media/index.js';
import { summarizeSpeechProfile } from '../domains/speech/index.js';
import { desktopPackageRoot } from '../infra/app-paths.js';
import { findVerifiedFfmpeg } from '../infra/media/ffmpeg-bin.js';
import {
  probeHardware,
  runEnvironmentPreflight,
  type PreflightDependencies,
} from '../infra/preflight/index.js';
import type { WorkbenchHostContext } from './types.js';

const modelMarkers = new Set(['manifest.json', 'config.json', 'model.safetensors']);

/** 模型库或扫描中的子目录可能尚未创建或刚被移除；权限错误仍交给体检器降级。 */
async function readEntries(directory: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  });
  signal.throwIfAborted();
  return entries;
}

/** 只看一级真实目录内的文件名，不创建目录、不跟随符号链接，也不加载模型。 */
async function countLocalModels(directory: string, signal: AbortSignal) {
  let count = 0;
  for (const entry of await readEntries(directory, signal)) {
    if (entry.name.startsWith('.') || !entry.isDirectory()) continue;
    const files = await readEntries(join(directory, entry.name), signal);
    if (
      files.some(
        (file) => file.isFile() && (modelMarkers.has(file.name) || file.name.endsWith('.onnx')),
      )
    ) {
      count++;
    }
  }
  return count;
}

async function probeMediaEngine(ctx: WorkbenchHostContext, signal: AbortSignal) {
  const directory =
    ctx.options.compositionAssetsDir ?? join(desktopPackageRoot(), 'resources', 'composition');
  // 引擎与权限独立降级，许可证校验失败也要保留可读的权限摘要。
  const [ffmpeg, assets, permissions] = await Promise.all([
    findVerifiedFfmpeg(ctx.preferences.ffmpegPath, signal).catch(() => undefined),
    hasCompositionAssets(directory, signal).catch(() => false),
    Promise.resolve()
      .then(() => ctx.options.probeMediaPermissions?.(signal))
      .catch(() => undefined),
  ]);
  signal.throwIfAborted();
  return { ready: Boolean(ffmpeg && assets), ...(permissions && { permissions }) };
}

function isDirectorReady(ctx: WorkbenchHostContext) {
  return (
    ctx.agents.availabilitySnapshot().some((item) => item.status === 'ready') ||
    ctx.agents.detectedAgents.length > 0
  );
}

/** 复用宿主首次通道发现，超时和重跑只取消本轮等待，不中断后台发现或发起新连接。 */
async function probeDirector(ctx: WorkbenchHostContext, signal: AbortSignal) {
  signal.throwIfAborted();
  if (isDirectorReady(ctx)) return true;
  if (!ctx.initialAgentDetection) return false;
  let listener: ReturnType<typeof addAbortListener> | undefined;
  const interrupted = new Promise<void>((resolve) => {
    listener = addAbortListener(signal, () => resolve());
  });
  try {
    await Promise.race([ctx.initialAgentDetection, interrupted]);
    signal.throwIfAborted();
    return isDirectorReady(ctx);
  } finally {
    listener?.[Symbol.dispose]();
  }
}

function localProbes(ctx: WorkbenchHostContext): PreflightDependencies {
  const modelsDir = ctx.preferences.modelsDirectory ?? join(ctx.config.configDir, 'models');
  return {
    probeCompute: (signal) => probeHardware(modelsDir, signal),
    probeMediaEngine: (signal) => probeMediaEngine(ctx, signal),
    probeDirector: (signal) => probeDirector(ctx, signal),
    probeVoice: async (signal) => ({
      localModelCount: await countLocalModels(modelsDir, signal),
      hasSpeechConfig: ctx.preferences.speechProfiles.some(
        (profile) => profile.enabled && summarizeSpeechProfile(profile).configured,
      ),
    }),
    ...ctx.options.preflightProbes,
  };
}

/** 取消不清空已发布的快照，新一轮由执行器统一初始化。 */
export function cancelEnvironmentPreflight(ctx: WorkbenchHostContext): void {
  ctx.preflightAbort?.abort();
  ctx.preflightAbort = undefined;
}

/** 只有最新轮次可广播或释放自己的句柄，旧请求被取代时静默返回当前快照。 */
export async function startEnvironmentPreflight(
  ctx: WorkbenchHostContext,
  trigger: EnvironmentPreflightState['trigger'],
): Promise<EnvironmentPreflightState> {
  if (ctx.closed) return ctx.preflight;
  cancelEnvironmentPreflight(ctx);
  const runId = ++ctx.preflightRunId;
  const controller = new AbortController();
  ctx.preflightAbort = controller;
  const signal = AbortSignal.any([ctx.shutdown.signal, controller.signal]);
  const timeoutMs = ctx.options.preflightTimeoutMs;
  try {
    await runEnvironmentPreflight(localProbes(ctx), {
      runId,
      trigger,
      signal,
      ...(timeoutMs !== undefined && { timeoutMs }),
      onUpdate(state) {
        if (runId !== ctx.preflightRunId || ctx.closed) return;
        ctx.preflight = state;
        ctx.broadcast();
      },
    });
  } catch (error) {
    if (!signal.aborted && !ctx.closed && !(error instanceof Error && error.name === 'AbortError'))
      throw error;
  } finally {
    if (ctx.preflightRunId === runId) ctx.preflightAbort = undefined;
  }
  return ctx.preflight;
}
