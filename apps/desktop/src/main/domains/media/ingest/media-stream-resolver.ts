import type { AssetRecord } from '@linetest/contracts';
import { openRegisteredAssetForRead, sameFileIdentity, type FileIdentity } from './asset-ingest.js';
import { openProxyFileForRead, type MediaStreamResolution } from './media-protocol.js';
import { classifyProxyFsError } from './proxy-manager.js';
import {
  handleProxyCorruption,
  handleProxyTransientFailure,
  handleProxyUpgradeNeeded,
} from './proxy-lifecycle.js';
import {
  findActiveSessionAsset,
  type MediaSessionState,
  type ReadyProxyResolution,
  type VideoProxyEntry,
} from './session-types.js';
import { resolveReadyProxyEntry, verifyAssetIdentity } from './source-verification.js';

function createBaseValidityChecker(
  state: MediaSessionState,
  asset: AssetRecord,
  checkStillActive: () => boolean,
): () => boolean {
  const { repo } = state.editor;
  const registeredInBase = repo.work.assets.some(
    (item) => item.id === asset.id && item.sha256 === asset.sha256,
  );
  let lastCheckedWork = repo.work;
  // 每块仅做廉价状态检查（未关闭、未切换及正式作品引用未变）；试看视图与 sha256 复核随 fstat 节流执行。
  return () => {
    if (!state.isActive()) return false;
    if (registeredInBase) {
      if (repo.work === lastCheckedWork) return true;
      if (!checkStillActive()) return false;
      lastCheckedWork = repo.work;
      return true;
    }
    return state.mayHavePreview;
  };
}

async function resolveAssetMediaStream(
  state: MediaSessionState,
  asset: AssetRecord,
  checkAssetStillActive: () => boolean,
  signal?: AbortSignal,
): Promise<MediaStreamResolution> {
  try {
    const openedFile = await openRegisteredAssetForRead(state.editor.repo.directory, asset);
    try {
      const verification = await verifyAssetIdentity(state, asset, openedFile.identity, signal);
      if (verification !== 'verified' || !checkAssetStillActive()) {
        await openedFile.handle.close().catch(() => {});
        return { status: 'forbidden' };
      }
      const isStillValid = createBaseValidityChecker(state, asset, checkAssetStillActive);
      const isArchived = asset.location.kind === 'archived';
      const verifyFileUnchanged = async () => {
        if (!checkAssetStillActive()) return false;
        try {
          const stat = await openedFile.handle.stat({ bigint: true });
          const unchanged =
            stat.isFile() &&
            (!isArchived || stat.nlink === 1n) &&
            stat.size === openedFile.identity.size &&
            stat.mtimeNs === openedFile.identity.mtimeNs &&
            stat.ctimeNs === openedFile.identity.ctimeNs;
          if (!unchanged) {
            const currentCached = state.verifiedAssets.get(asset.id);
            if (currentCached && sameFileIdentity(currentCached, openedFile.identity)) {
              state.verifiedAssets.delete(asset.id);
            }
          }
          return unchanged;
        } catch {
          return false;
        }
      };
      return {
        status: 'ok',
        handle: openedFile.handle,
        mimeType: openedFile.mimeType,
        sizeBytes: openedFile.sizeBytes,
        isStillValid,
        verifyFileUnchanged,
      };
    } catch (error) {
      await openedFile.handle.close().catch(() => {});
      throw error;
    }
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    const text = error instanceof Error ? error.message : '';
    if (code === 'ENOENT' || text.includes('素材文件不存在')) return { status: 'not_found' };
    return { status: 'forbidden' };
  }
}

function handleNonOkProxyResolution(
  state: MediaSessionState,
  asset: AssetRecord,
  entry: VideoProxyEntry,
  resolution: ReadyProxyResolution,
): MediaStreamResolution {
  if (resolution.status === 'transient') {
    handleProxyTransientFailure(state, asset, entry, resolution.reason);
    return { status: 'forbidden' };
  }
  if (resolution.status === 'upgrade_needed') {
    handleProxyUpgradeNeeded(state, asset, entry);
    return { status: 'not_found' };
  }
  handleProxyCorruption(state, asset, entry);
  return { status: 'not_found' };
}

type OpenedProxyFile = Awaited<ReturnType<typeof openProxyFileForRead>>;

interface OpenProxyRetryInput {
  readonly state: MediaSessionState;
  readonly asset: AssetRecord;
  readonly entry: VideoProxyEntry;
  readonly readyProxyPath: string;
  readonly checkProxyStillActive: () => boolean;
  readonly signal?: AbortSignal | undefined;
}

async function handleProxyOpenIdentityChange(
  input: OpenProxyRetryInput,
  openAttempt: number,
  reason: string,
): Promise<Extract<ReadyProxyResolution, { status: 'ok' }> | MediaStreamResolution> {
  const { state, asset, entry, readyProxyPath, checkProxyStillActive, signal } = input;
  if (openAttempt > 0) {
    handleProxyTransientFailure(state, asset, entry, reason);
    return { status: 'forbidden' };
  }
  let recheck: ReadyProxyResolution;
  try {
    recheck = await resolveReadyProxyEntry(state, asset, entry, {
      forceHashCheck: true,
      requestSignal: signal,
    });
  } catch {
    return { status: 'forbidden' };
  }
  if (recheck.status !== 'ok' || recheck.proxyPath !== readyProxyPath) {
    return handleNonOkProxyResolution(state, asset, entry, recheck);
  }
  return checkProxyStillActive() ? recheck : { status: 'forbidden' };
}

async function handleOpenProxyError(
  input: OpenProxyRetryInput,
  openAttempt: number,
  error: unknown,
): Promise<Extract<ReadyProxyResolution, { status: 'ok' }> | MediaStreamResolution> {
  const { state, asset, entry, signal } = input;
  if (signal?.aborted || state.signal.aborted) return { status: 'forbidden' };
  const classified = classifyProxyFsError(error);
  if (classified.kind === 'changed') {
    return handleProxyOpenIdentityChange(input, openAttempt, classified.reason);
  }
  if (classified.kind === 'transient') {
    handleProxyTransientFailure(state, asset, entry, classified.reason);
    return { status: 'forbidden' };
  }
  handleProxyCorruption(state, asset, entry);
  return { status: 'not_found' };
}

async function openVerifiedProxyWithRetry(
  input: OpenProxyRetryInput,
  initial: Extract<ReadyProxyResolution, { status: 'ok' }>,
): Promise<{ ok: true; opened: OpenedProxyFile } | { ok: false; response: MediaStreamResolution }> {
  const { state, entry } = input;
  const openProxy = state.deps.openProxyFileForRead ?? openProxyFileForRead;
  let verified = initial;
  // 打开前或打开期间若发生文件身份变化（如外部 touch），重新校验一次；通过后用新身份重新打开，连续两次变化按暂时性错误处理。
  for (let openAttempt = 0; openAttempt < 2; openAttempt += 1) {
    try {
      const candidate = await openProxy(verified.proxyPath, verified.index.proxySizeBytes);
      if (!entry.proxyIdentity || sameFileIdentity(candidate.identity, entry.proxyIdentity)) {
        return { ok: true, opened: candidate };
      }
      await candidate.handle.close().catch(() => {});
      const next = await handleProxyOpenIdentityChange(
        input,
        openAttempt,
        '读取期间代理文件身份已变化',
      );
      if ('proxyPath' in next) {
        verified = next;
        continue;
      }
      return { ok: false, response: next };
    } catch (error) {
      const next = await handleOpenProxyError(input, openAttempt, error);
      if ('proxyPath' in next) {
        verified = next;
        continue;
      }
      return { ok: false, response: next };
    }
  }
  return { ok: false, response: { status: 'forbidden' } };
}

function createProxyUnchangedVerifier(input: {
  state: MediaSessionState;
  asset: AssetRecord;
  entry: VideoProxyEntry;
  opened: OpenedProxyFile;
  checkProxyStillActive: () => boolean;
}): () => Promise<boolean> {
  const { state, asset, entry, opened, checkProxyStillActive } = input;
  const activeIdentity: FileIdentity = opened.identity;
  return async () => {
    if (!checkProxyStillActive()) return false;
    try {
      const stat = await opened.handle.stat({ bigint: true });
      const unchanged =
        stat.isFile() &&
        stat.nlink === 1n &&
        stat.size === activeIdentity.size &&
        stat.mtimeNs === activeIdentity.mtimeNs &&
        stat.ctimeNs === activeIdentity.ctimeNs;
      if (!unchanged) {
        // 流式读取期间身份发生变化时先按内容哈希复核，仅确认损坏才删缓存重试，避免对 touch 或暂态错误误删。
        const recheck = await resolveReadyProxyEntry(state, asset, entry, { forceHashCheck: true });
        if (recheck.status === 'corrupt') handleProxyCorruption(state, asset, entry);
        else if (recheck.status === 'transient')
          handleProxyTransientFailure(state, asset, entry, recheck.reason);
        else if (recheck.status === 'upgrade_needed') handleProxyUpgradeNeeded(state, asset, entry);
      }
      return unchanged;
    } catch (error) {
      const classified = classifyProxyFsError(error);
      if (classified.kind === 'transient' || classified.kind === 'changed') {
        handleProxyTransientFailure(state, asset, entry, classified.reason);
      }
      return false;
    }
  };
}

async function resolveProxyMediaStream(
  state: MediaSessionState,
  asset: AssetRecord,
  checkAssetStillActive: () => boolean,
  signal?: AbortSignal,
): Promise<MediaStreamResolution> {
  const entry = state.videoProxies.get(asset.id);
  if (
    !entry ||
    entry.state.status !== 'ready' ||
    entry.state.sourceSha256 !== asset.sha256 ||
    !entry.proxyPath ||
    !entry.index
  ) {
    return { status: 'not_found' };
  }
  const readyProxyPath = entry.proxyPath;
  let resolution: ReadyProxyResolution;
  try {
    resolution = await resolveReadyProxyEntry(state, asset, entry, { requestSignal: signal });
  } catch {
    return { status: 'forbidden' };
  }
  if (resolution.status !== 'ok' || resolution.proxyPath !== readyProxyPath) {
    return handleNonOkProxyResolution(state, asset, entry, resolution);
  }
  const checkProxyStillActive = () => {
    if (!checkAssetStillActive()) return false;
    const currentEntry = state.videoProxies.get(asset.id);
    return (
      currentEntry === entry &&
      currentEntry.state.status === 'ready' &&
      currentEntry.state.sourceSha256 === asset.sha256 &&
      currentEntry.proxyPath === readyProxyPath
    );
  };
  if (!checkProxyStillActive()) return { status: 'forbidden' };
  const baseValid = createBaseValidityChecker(state, asset, checkAssetStillActive);
  const isStillValid = () => {
    const currentEntry = state.videoProxies.get(asset.id);
    if (
      currentEntry !== entry ||
      currentEntry.state.status !== 'ready' ||
      currentEntry.proxyPath !== readyProxyPath
    ) {
      return false;
    }
    return baseValid();
  };
  const openedResult = await openVerifiedProxyWithRetry(
    { state, asset, entry, readyProxyPath, checkProxyStillActive, signal },
    resolution,
  );
  if (!openedResult.ok) return openedResult.response;
  const { opened } = openedResult;
  if (!checkProxyStillActive()) {
    await opened.handle.close().catch(() => {});
    return { status: 'forbidden' };
  }
  return {
    status: 'ok',
    handle: opened.handle,
    mimeType: opened.mimeType,
    sizeBytes: opened.sizeBytes,
    isStillValid,
    verifyFileUnchanged: createProxyUnchangedVerifier({
      state,
      asset,
      entry,
      opened,
      checkProxyStillActive,
    }),
  };
}

/**
 * 仅供主进程只读媒体协议解析当前打开作品中的已登记视频素材或其已就绪代理。
 */
export async function resolveMediaStream(
  state: MediaSessionState,
  kind: 'asset' | 'proxy',
  id: string,
  signal?: AbortSignal,
): Promise<MediaStreamResolution> {
  const asset = findActiveSessionAsset(state, id);
  if (!asset) return { status: 'not_found' };
  if (asset.kind !== 'video') return { status: 'forbidden' };
  const checkAssetStillActive = () =>
    state.isActive() && findActiveSessionAsset(state, id)?.sha256 === asset.sha256;
  return kind === 'asset'
    ? resolveAssetMediaStream(state, asset, checkAssetStillActive, signal)
    : resolveProxyMediaStream(state, asset, checkAssetStillActive, signal);
}
