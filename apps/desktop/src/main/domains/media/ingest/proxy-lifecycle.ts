import { rmSync } from 'node:fs';
import type { AssetRecord } from '@linetest/contracts';
import { workPath } from '../../../infra/acp-policy.js';
import { ensureVideoProxy, type VideoProxyResult } from './proxy-manager.js';
import {
  PROXY_TRANSIENT_RETRY_MS,
  collectActiveSessionVideos,
  findActiveSessionAsset,
  inspectProxyFileIdentity,
  sanitizeProxyReason,
  type MediaSessionState,
  type ReadyProxyResolution,
  type VideoProxyEntry,
} from './session-types.js';
import { resolveReadyProxyEntry, verifyAssetIdentity } from './source-verification.js';

/** 仅删除当前作品 `.linetest/proxies/` 下本素材 sha256 前缀命名的代理视频与索引文件，失败不抛出。 */
function removeProxyCacheFiles(directory: string, sourceSha256: string): void {
  const stem = `.linetest/proxies/${sourceSha256.slice(0, 16)}`;
  for (const rel of [`${stem}.720p.mp4`, `${stem}.index.json`]) {
    try {
      rmSync(workPath(directory, rel), { force: true });
    } catch {
      // 清理损坏或无权限的旧代理文件失败时不阻断自愈重试。
    }
  }
}

/** 清理单个素材挂起的暂时性代理错误延迟复核定时器。 */
export function clearProxyTransientRetryTimer(state: MediaSessionState, assetId: string): void {
  const timer = state.proxyTransientRetryTimers.get(assetId);
  if (timer !== undefined) {
    clearTimeout(timer);
    state.proxyTransientRetryTimers.delete(assetId);
  }
}

/** 作品关闭或切换时清理该作品全部暂时性代理错误延迟复核定时器。 */
export function clearAllProxyTransientRetryTimers(state: MediaSessionState): void {
  for (const timer of state.proxyTransientRetryTimers.values()) clearTimeout(timer);
  state.proxyTransientRetryTimers.clear();
}

function matchesReadyEntry(
  state: MediaSessionState,
  asset: AssetRecord,
  expectedEntry: VideoProxyEntry,
): boolean {
  if (!state.isActive() || state.signal.aborted) return false;
  const currentEntry = state.videoProxies.get(asset.id);
  return Boolean(
    currentEntry &&
    currentEntry === expectedEntry &&
    currentEntry.state.status === 'ready' &&
    currentEntry.state.sourceSha256 === asset.sha256,
  );
}

/** 暂时性失败延迟到期后执行一次重新校验：成功恢复 ready，再次失败则保持 failed 且不再继续安排重试。 */
async function retryTransientProxyFailure(
  state: MediaSessionState,
  asset: AssetRecord,
  failedEntry: VideoProxyEntry,
): Promise<void> {
  if (!state.isActive() || state.signal.aborted) return;
  if (state.videoProxies.get(asset.id) !== failedEntry) return;
  const latestAsset = findActiveSessionAsset(state, asset.id);
  if (!latestAsset || latestAsset.kind !== 'video' || latestAsset.sha256 !== asset.sha256) return;
  let resolution: ReadyProxyResolution;
  try {
    resolution = await resolveReadyProxyEntry(state, latestAsset, failedEntry, {
      forceHashCheck: true,
      allowFailedEntry: true,
    });
  } catch {
    return;
  }
  if (!state.isActive() || state.signal.aborted) return;
  if (state.videoProxies.get(asset.id) !== failedEntry) return;
  const activeAfter = findActiveSessionAsset(state, asset.id);
  if (!activeAfter || activeAfter.kind !== 'video' || activeAfter.sha256 !== asset.sha256) return;
  if (resolution.status !== 'ok') return;
  state.videoProxies.set(asset.id, {
    state: {
      status: 'ready',
      sourceSha256: asset.sha256,
      sourceWidthPx: resolution.index.sourceWidthPx,
      sourceHeightPx: resolution.index.sourceHeightPx,
      frameCount: resolution.index.sourceFrameTicks.length,
    },
    proxyPath: resolution.proxyPath,
    indexPath: resolution.indexPath,
    index: resolution.index,
    proxyIdentity: resolution.proxyIdentity,
    indexIdentity: resolution.indexIdentity,
  });
  state.broadcast();
}

/** 为暂时性失败的代理条目安排一次延迟重新校验；作品关闭/切换或条目被替换时自动取消。 */
function scheduleProxyTransientRetry(
  state: MediaSessionState,
  asset: AssetRecord,
  failedEntry: VideoProxyEntry,
): void {
  clearProxyTransientRetryTimer(state, asset.id);
  if (!state.isActive() || state.signal.aborted) return;
  if (!failedEntry.proxyPath || !failedEntry.index) return;
  const timer = setTimeout(() => {
    if (state.proxyTransientRetryTimers.get(asset.id) === timer) {
      state.proxyTransientRetryTimers.delete(asset.id);
    }
    void retryTransientProxyFailure(state, asset, failedEntry).catch(() => {});
  }, PROXY_TRANSIENT_RETRY_MS);
  state.proxyTransientRetryTimers.set(asset.id, timer);
}

/**
 * 代理就绪条目在确认缺失、索引损坏或内容哈希不符时将其置为 failed（不含路径）并广播，
 * 并在本次打开作品期间对同一素材 + sha256 最多自动重试入队 1 次，防止死循环。
 */
export function handleProxyCorruption(
  state: MediaSessionState,
  asset: AssetRecord,
  expectedEntry: VideoProxyEntry,
): void {
  if (!matchesReadyEntry(state, asset, expectedEntry)) return;
  clearProxyTransientRetryTimer(state, asset.id);
  state.verifiedProxies.delete(asset.id);
  state.videoProxies.set(asset.id, {
    state: {
      status: 'failed',
      sourceSha256: asset.sha256,
      reason: '视频代理缓存缺失或已损坏',
    },
  });
  state.broadcast();
  const retryKey = `${asset.id}:${asset.sha256}`;
  if (!state.proxyAutoRetries.has(retryKey)) {
    state.proxyAutoRetries.add(retryKey);
    // 重试入队前先删除确认损坏或残缺的代理与索引文件，确保重新生成而非误复用旧缓存。
    removeProxyCacheFiles(state.editor.repo.directory, asset.sha256);
    prepareVideoProxy(state, asset, true);
  }
}

/**
 * 代理读取遇到 EMFILE/EACCES/EIO 等暂时性或权限类错误时仅置为 failed（带可读原因）并广播，
 * 严禁删除磁盘上的代理缓存文件，也不消耗损坏自动重试次数；同时安排一次延迟自动重新校验。
 */
export function handleProxyTransientFailure(
  state: MediaSessionState,
  asset: AssetRecord,
  expectedEntry: VideoProxyEntry,
  reason: string,
): void {
  if (!matchesReadyEntry(state, asset, expectedEntry)) return;
  const failedEntry: VideoProxyEntry = {
    state: {
      status: 'failed',
      sourceSha256: asset.sha256,
      reason: sanitizeProxyReason(reason, '读取视频代理时发生暂时性系统错误'),
    },
    ...(expectedEntry.proxyPath && { proxyPath: expectedEntry.proxyPath }),
    ...(expectedEntry.indexPath && { indexPath: expectedEntry.indexPath }),
    ...(expectedEntry.index && { index: expectedEntry.index }),
    ...(expectedEntry.proxyIdentity && { proxyIdentity: expectedEntry.proxyIdentity }),
    ...(expectedEntry.indexIdentity && { indexIdentity: expectedEntry.indexIdentity }),
  };
  state.videoProxies.set(asset.id, failedEntry);
  state.broadcast();
  scheduleProxyTransientRetry(state, asset, failedEntry);
}

/** 旧版索引缺少 proxySha256 时走升级重新生成路径，不消耗损坏自动重试次数；须校验同一代 entry。 */
export function handleProxyUpgradeNeeded(
  state: MediaSessionState,
  asset: AssetRecord,
  expectedEntry: VideoProxyEntry,
): void {
  if (!matchesReadyEntry(state, asset, expectedEntry)) return;
  clearProxyTransientRetryTimer(state, asset.id);
  state.verifiedProxies.delete(asset.id);
  state.videoProxies.delete(asset.id);
  prepareVideoProxy(state, asset, true);
}

function findMatchingActiveVideo(
  state: MediaSessionState,
  asset: AssetRecord,
): AssetRecord | undefined {
  const latest = collectActiveSessionVideos(state).videos.get(asset.id);
  return latest && latest.kind === 'video' && latest.sha256 === asset.sha256 ? latest : undefined;
}

function dropStalePendingProxy(state: MediaSessionState, asset: AssetRecord): void {
  const currentEntry = state.videoProxies.get(asset.id);
  if (
    currentEntry?.state.status === 'pending' &&
    currentEntry.state.sourceSha256 === asset.sha256
  ) {
    state.videoProxies.delete(asset.id);
    state.broadcast();
  }
}

function applyReadyProxyResult(
  state: MediaSessionState,
  asset: AssetRecord,
  latest: AssetRecord,
  result: Extract<VideoProxyResult, { status: 'ready' }>,
): void {
  const proxyIdRes = inspectProxyFileIdentity(result.proxyPath);
  const indexIdRes = inspectProxyFileIdentity(result.indexPath);
  if (proxyIdRes.status === 'transient' || indexIdRes.status === 'transient') {
    const reason =
      proxyIdRes.status === 'transient'
        ? proxyIdRes.reason
        : indexIdRes.status === 'transient'
          ? indexIdRes.reason
          : '读取视频代理时发生暂时性系统错误';
    const failedEntry: VideoProxyEntry = {
      state: {
        status: 'failed',
        sourceSha256: asset.sha256,
        reason: sanitizeProxyReason(reason, '读取视频代理时发生暂时性系统错误'),
      },
      proxyPath: result.proxyPath,
      indexPath: result.indexPath,
      index: result.index,
    };
    state.videoProxies.set(asset.id, failedEntry);
    state.broadcast();
    scheduleProxyTransientRetry(state, latest, failedEntry);
    return;
  }
  const proxyIdentity = proxyIdRes.status === 'ok' ? proxyIdRes.identity : undefined;
  const indexIdentity = indexIdRes.status === 'ok' ? indexIdRes.identity : undefined;
  state.videoProxies.set(asset.id, {
    state: {
      status: 'ready',
      sourceSha256: asset.sha256,
      sourceWidthPx: result.index.sourceWidthPx,
      sourceHeightPx: result.index.sourceHeightPx,
      frameCount: result.index.sourceFrameTicks.length,
    },
    proxyPath: result.proxyPath,
    indexPath: result.indexPath,
    index: result.index,
    ...(proxyIdentity && { proxyIdentity }),
    ...(indexIdentity && { indexIdentity }),
  });
  state.broadcast();
}

function applyNonReadyProxyResult(
  state: MediaSessionState,
  asset: AssetRecord,
  status: 'unavailable' | 'failed',
  reason: unknown,
): void {
  state.videoProxies.set(asset.id, {
    state: {
      status,
      sourceSha256: asset.sha256,
      reason: sanitizeProxyReason(reason, '视频代理生成失败'),
    },
  });
  state.broadcast();
}

function onProxySourceVerified(
  state: MediaSessionState,
  asset: AssetRecord,
  identity: { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint },
): void {
  if (state.isActive() && findMatchingActiveVideo(state, asset)) {
    state.rejectedAssets.delete(asset.id);
    state.verifiedAssets.set(asset.id, { sha256: asset.sha256, ...identity });
  }
}

function finalizePreparedProxyOutcome(
  state: MediaSessionState,
  asset: AssetRecord,
  latest: AssetRecord,
  result: VideoProxyResult,
): void {
  if (!state.isActive() || state.signal.aborted) return;
  if (!findMatchingActiveVideo(state, asset)) {
    dropStalePendingProxy(state, asset);
    return;
  }
  if (result.status === 'ready') applyReadyProxyResult(state, asset, latest, result);
  else applyNonReadyProxyResult(state, asset, result.status, result.reason);
}

async function runPreparedProxyTask(state: MediaSessionState, asset: AssetRecord): Promise<void> {
  if (!state.isActive() || state.signal.aborted) return;
  const latest = findMatchingActiveVideo(state, asset);
  if (!latest) {
    dropStalePendingProxy(state, asset);
    return;
  }
  const currentEntry = state.videoProxies.get(asset.id);
  if (currentEntry?.state.status === 'ready' && currentEntry.state.sourceSha256 === asset.sha256) {
    return;
  }
  const runProxy = state.deps.ensureVideoProxy ?? ensureVideoProxy;
  try {
    // 任务真正开始执行时再读取当前 FFmpeg 路径，确保排队期间的路径修改对未开始任务生效。
    const result = await runProxy(state.editor.repo.directory, latest, {
      ffmpegPath: state.ffmpegPath(),
      signal: state.signal,
      onSourceVerified: (identity) => onProxySourceVerified(state, asset, identity),
      verifySourceIdentity: (identity, verifySignal) =>
        verifyAssetIdentity(state, latest, identity, verifySignal),
    });
    finalizePreparedProxyOutcome(state, asset, latest, result);
  } catch (error) {
    if (!state.isActive() || state.signal.aborted) return;
    if (!findMatchingActiveVideo(state, asset)) {
      dropStalePendingProxy(state, asset);
      return;
    }
    applyNonReadyProxyResult(state, asset, 'failed', error);
  }
}

/** 按作品串行补生成或复用 720p 视频代理，状态变化通过快照广播推送，作品切换或关闭时自动取消。 */
export function prepareVideoProxy(
  state: MediaSessionState,
  asset: AssetRecord,
  notifyPending = true,
): void {
  if (asset.kind !== 'video') return;
  const existing = state.videoProxies.get(asset.id);
  const alreadyHandled =
    existing &&
    existing.state.sourceSha256 === asset.sha256 &&
    (existing.state.status === 'ready' || existing.state.status === 'pending');
  if (alreadyHandled) return;
  clearProxyTransientRetryTimer(state, asset.id);
  state.verifiedProxies.delete(asset.id);
  state.videoProxies.set(asset.id, {
    state: { status: 'pending', sourceSha256: asset.sha256 },
  });
  if (notifyPending && state.isActive()) state.broadcast();
  state.proxyQueue = state.proxyQueue
    .then(() => runPreparedProxyTask(state, asset))
    .catch(() => {});
}
