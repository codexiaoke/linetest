import type { AssetRecord, VideoProxyIndex } from '@linetest/contracts';
import {
  clearProxyTransientRetryTimer,
  handleProxyCorruption,
  handleProxyTransientFailure,
  handleProxyUpgradeNeeded,
  prepareVideoProxy,
} from './proxy-lifecycle.js';
import {
  collectActiveSessionVideos,
  findActiveSessionAsset,
  type MediaSessionState,
  type ReadyProxyResolution,
  type VideoProxyEntry,
} from './session-types.js';
import { resolveReadyProxyEntry } from './source-verification.js';

function pruneStaleIdentityCaches(
  state: MediaSessionState,
  activeVideos: ReadonlyMap<string, AssetRecord>,
): void {
  for (const [assetId, cached] of [...state.verifiedAssets]) {
    const active = activeVideos.get(assetId);
    if (active && active.sha256 !== cached.sha256) state.verifiedAssets.delete(assetId);
  }
  for (const [assetId, cached] of [...state.rejectedAssets]) {
    const active = activeVideos.get(assetId);
    if (active && active.sha256 !== cached.sha256) state.rejectedAssets.delete(assetId);
  }
  for (const [assetId, cached] of [...state.verifiedProxies]) {
    const active = activeVideos.get(assetId);
    if (!active || active.sha256 !== cached.sourceSha256) state.verifiedProxies.delete(assetId);
  }
}

function enqueueMissingVideoProxies(
  state: MediaSessionState,
  activeVideos: ReadonlyMap<string, AssetRecord>,
): boolean {
  let changed = false;
  for (const asset of activeVideos.values()) {
    const existing = state.videoProxies.get(asset.id);
    if (!existing || existing.state.sourceSha256 !== asset.sha256) {
      prepareVideoProxy(state, asset, false);
      changed = true;
    }
  }
  return changed;
}

function isReconcileSnapshotCurrent(
  state: MediaSessionState,
  baseWork: MediaSessionState['editor']['repo']['work'],
  previewCardId: string | undefined,
  force: boolean,
): boolean {
  return Boolean(
    !force &&
    state.lastReconciled?.work === baseWork &&
    state.lastReconciled.previewCardId === previewCardId,
  );
}

/**
 * 将视频代理状态表与当前作品（含试看投影）的视频素材集合对账：
 * 缺失或 sha256 已变更的视频素材入队补生成；按 repo.work 引用与试看卡 ID 记忆上次对账结果，内建重入保护。
 */
export function reconcileVideoProxies(
  state: MediaSessionState,
  notify = true,
  force = false,
): void {
  if (!state.isActive() || state.signal.aborted || state.reconcilingProxies) return;
  const baseWork = state.editor.repo.work;
  if (!state.mayHavePreview && isReconcileSnapshotCurrent(state, baseWork, undefined, force)) {
    return;
  }

  state.reconcilingProxies = true;
  let changed: boolean;
  try {
    const { videos: activeVideos, previewCardId } = collectActiveSessionVideos(state);
    if (isReconcileSnapshotCurrent(state, baseWork, previewCardId, force)) return;
    pruneStaleIdentityCaches(state, activeVideos);
    changed = enqueueMissingVideoProxies(state, activeVideos);
    state.lastReconciled = { work: baseWork, previewCardId };
  } finally {
    state.reconcilingProxies = false;
  }
  if (notify && changed && state.isActive()) state.broadcast();
}

/** FFmpeg 路径变更后清除不可用或失败的代理条目与自动重试记录，使下一次对账按新路径重新生成。 */
export function resetUnavailableProxies(state: MediaSessionState): void {
  for (const [assetId, entry] of [...state.videoProxies]) {
    if (entry.state.status === 'unavailable' || entry.state.status === 'failed') {
      clearProxyTransientRetryTimer(state, assetId);
      state.videoProxies.delete(assetId);
      state.proxyAutoRetries.delete(`${assetId}:${entry.state.sourceSha256}`);
    }
  }
}

function findReadyEntryForDecodeReport(
  state: MediaSessionState,
  assetId: string,
  sourceSha256: string,
): { asset: AssetRecord; entry: VideoProxyEntry } | undefined {
  if (!state.isActive() || state.signal.aborted) return undefined;
  const asset = findActiveSessionAsset(state, assetId);
  if (!asset || asset.kind !== 'video' || asset.sha256 !== sourceSha256) return undefined;
  const entry = state.videoProxies.get(assetId);
  if (
    !entry ||
    entry.state.status !== 'ready' ||
    entry.state.sourceSha256 !== sourceSha256 ||
    !entry.proxyPath ||
    !entry.index
  ) {
    return undefined;
  }
  return { asset, entry };
}

function applyDecodeFailureResolution(
  state: MediaSessionState,
  asset: AssetRecord,
  entry: VideoProxyEntry,
  resolution: ReadyProxyResolution,
): void {
  if (resolution.status === 'corrupt') {
    handleProxyCorruption(state, asset, entry);
    return;
  }
  if (resolution.status === 'upgrade_needed') {
    handleProxyUpgradeNeeded(state, asset, entry);
    return;
  }
  if (resolution.status === 'transient') {
    handleProxyTransientFailure(state, asset, entry, resolution.reason);
    return;
  }
  // 代理文件完整但 Chromium 无法解码：置为 failed 且不删文件、不重新生成，避免死循环。
  clearProxyTransientRetryTimer(state, asset.id);
  state.verifiedProxies.delete(asset.id);
  state.videoProxies.set(asset.id, {
    state: { status: 'failed', sourceSha256: asset.sha256, reason: '代理无法在预览中解码' },
  });
  state.broadcast();
}

/**
 * 接收渲染进程上报的代理解码永久失败事件：
 * 强制重新校验代理内容哈希；哈希不符走坏损自愈，哈希一致置 failed 不重建，暂时性错误置 failed 且不删文件。
 */
export async function reportProxyDecodeFailure(
  state: MediaSessionState,
  assetId: string,
  sourceSha256: string,
): Promise<void> {
  const target = findReadyEntryForDecodeReport(state, assetId, sourceSha256);
  if (!target || state.inFlightProxyDecodeReports.has(assetId)) return;
  const { asset, entry } = target;
  state.inFlightProxyDecodeReports.add(assetId);
  try {
    let resolution: ReadyProxyResolution;
    try {
      resolution = await resolveReadyProxyEntry(state, asset, entry, { forceHashCheck: true });
    } catch {
      return;
    }
    const stillValid =
      state.isActive() &&
      !state.signal.aborted &&
      state.videoProxies.get(assetId) === entry &&
      entry.state.status === 'ready' &&
      findActiveSessionAsset(state, assetId)?.sha256 === sourceSha256;
    if (!stillValid) return;
    applyDecodeFailureResolution(state, asset, entry, resolution);
  } finally {
    state.inFlightProxyDecodeReports.delete(assetId);
  }
}

/** 读取已就绪视频代理的 v2 帧映射索引，不包含任何磁盘路径；磁盘校验失败时触发坏损自愈。 */
export async function readVideoProxyIndex(
  state: MediaSessionState,
  id: string,
): Promise<VideoProxyIndex> {
  const asset = findActiveSessionAsset(state, id);
  if (!asset) throw new Error('素材未登记');
  if (asset.kind !== 'video') throw new Error('预览代理仅适用于视频素材');
  const entry = state.videoProxies.get(id);
  if (
    !entry ||
    entry.state.status !== 'ready' ||
    entry.state.sourceSha256 !== asset.sha256 ||
    !entry.index
  ) {
    throw new Error('视频代理尚未就绪');
  }
  let resolvedIndex = entry.index;
  if (entry.proxyIdentity && entry.indexIdentity) {
    const resolution = await resolveReadyProxyEntry(state, asset, entry);
    if (resolution.status === 'transient') {
      handleProxyTransientFailure(state, asset, entry, resolution.reason);
      throw new Error(resolution.reason);
    }
    if (resolution.status === 'upgrade_needed') {
      handleProxyUpgradeNeeded(state, asset, entry);
      throw new Error('视频代理尚未就绪');
    }
    if (resolution.status !== 'ok') {
      handleProxyCorruption(state, asset, entry);
      throw new Error('视频代理尚未就绪');
    }
    resolvedIndex = resolution.index;
  }
  if (!state.isActive() || findActiveSessionAsset(state, id)?.sha256 !== asset.sha256) {
    throw new Error('读取期间作品或素材登记已变更');
  }
  return {
    ...resolvedIndex,
    sourceFrameTicks: [...resolvedIndex.sourceFrameTicks],
  };
}
