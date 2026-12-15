import type { AssetRecord } from '@linetest/contracts';
import { awaitWithAbort } from '../../../infra/abort.js';
import {
  hashFileHandle,
  openRegisteredAssetForRead,
  sameFileIdentity,
  type FileIdentity,
} from './asset-ingest.js';
import { toFileIdentity } from './media-probe.js';
import {
  classifyProxyFsError,
  readReadyVideoProxy,
  verifyVideoProxyFileHash,
  type ProxyHashCheckResult,
  type SourceIdentityVerificationResult,
} from './proxy-manager.js';
import {
  fileIdentityKey,
  findActiveSessionAsset,
  inspectProxyFileIdentity,
  isProxyEntryIdentityUnchanged,
  refreshVerifiedProxyEntry,
  type MediaSessionState,
  type ReadyProxyResolution,
  type ReloadProxyResult,
  type ResolveReadyProxyOptions,
  type VideoProxyEntry,
} from './session-types.js';

async function computeAssetVerification(
  state: MediaSessionState,
  asset: AssetRecord,
  identity: FileIdentity,
): Promise<SourceIdentityVerificationResult> {
  const runHash = state.deps.hashFileHandle ?? hashFileHandle;
  const hashFile = await openRegisteredAssetForRead(state.editor.repo.directory, asset);
  try {
    if (!sameFileIdentity(hashFile.identity, identity)) return 'changed';
    const digest = await runHash(hashFile.handle, state.signal);
    const identityAfter = toFileIdentity(await hashFile.handle.stat({ bigint: true }));
    if (!sameFileIdentity(identity, identityAfter)) return 'changed';
    const stillValid =
      state.isActive() &&
      !state.signal.aborted &&
      findActiveSessionAsset(state, asset.id)?.sha256 === asset.sha256;
    if (digest !== asset.sha256) {
      if (stillValid) {
        state.verifiedAssets.delete(asset.id);
        state.rejectedAssets.set(asset.id, { sha256: asset.sha256, ...identity });
      }
      return 'mismatch';
    }
    if (stillValid) {
      state.rejectedAssets.delete(asset.id);
      state.verifiedAssets.set(asset.id, { sha256: asset.sha256, ...identity });
    }
    return 'verified';
  } finally {
    await hashFile.handle.close().catch(() => {});
  }
}

/**
 * 共享原件流式 SHA-256 核验（带正/负缓存与在途去重）：
 * 同一“素材 ID + sha256 + 物理身份五元组”的并发请求与代理生成复用同一独立句柄哈希任务；
 * 共享哈希仅随 state.signal（作品关闭/切换）中止，单个请求中止只停止等待而不打断共享哈希。
 */
export async function verifyAssetIdentity(
  state: MediaSessionState,
  asset: AssetRecord,
  identity: FileIdentity,
  requestSignal?: AbortSignal,
): Promise<SourceIdentityVerificationResult> {
  const cached = state.verifiedAssets.get(asset.id);
  if (cached && cached.sha256 === asset.sha256 && sameFileIdentity(cached, identity)) {
    return 'verified';
  }
  const rejected = state.rejectedAssets.get(asset.id);
  if (rejected && rejected.sha256 === asset.sha256 && sameFileIdentity(rejected, identity)) {
    return 'mismatch';
  }
  state.signal.throwIfAborted();
  requestSignal?.throwIfAborted();
  const key = `${asset.id}:${asset.sha256}:${fileIdentityKey(identity)}`;
  let shared = state.inFlightAssetHashes.get(key);
  if (!shared) {
    const taskRef: { current?: Promise<SourceIdentityVerificationResult> } = {};
    const run = computeAssetVerification(state, asset, identity).finally(() => {
      if (taskRef.current && state.inFlightAssetHashes.get(key) === taskRef.current) {
        state.inFlightAssetHashes.delete(key);
      }
    });
    taskRef.current = run;
    // 所有请求提前中止时后台共享哈希可能随作品关闭拒绝，挂载空 catch 防止 unhandledRejection。
    void run.catch(() => {});
    state.inFlightAssetHashes.set(key, run);
    shared = run;
  }
  return awaitWithAbort(shared, requestSignal);
}

interface ProxyContentHashInput {
  readonly asset: AssetRecord;
  readonly proxyPath: string;
  readonly expectedSha256: string;
  readonly expectedSizeBytes: number;
  readonly identity: FileIdentity;
  readonly force?: boolean | undefined;
  readonly requestSignal?: AbortSignal | undefined;
  readonly expectedEntry?: VideoProxyEntry | undefined;
}

function updateProxyVerificationCache(
  state: MediaSessionState,
  input: ProxyContentHashInput,
  result: ProxyHashCheckResult,
): void {
  const { asset, expectedSha256, expectedEntry } = input;
  const callerEntryMatches =
    state.isActive() &&
    !state.signal.aborted &&
    findActiveSessionAsset(state, asset.id)?.sha256 === asset.sha256 &&
    (!expectedEntry || state.videoProxies.get(asset.id) === expectedEntry);
  if (!callerEntryMatches) return;
  if (result.status === 'ok') {
    state.verifiedProxies.set(asset.id, {
      sourceSha256: asset.sha256,
      proxySha256: expectedSha256,
      ...result.identity,
    });
  } else if (result.status === 'corrupt') {
    state.verifiedProxies.delete(asset.id);
  }
}

async function runSharedProxyHashCheck(
  state: MediaSessionState,
  input: ProxyContentHashInput,
): Promise<ProxyHashCheckResult> {
  const { asset, proxyPath, expectedSha256, expectedSizeBytes } = input;
  const result = await verifyVideoProxyFileHash(proxyPath, expectedSha256, expectedSizeBytes, {
    signal: state.signal,
    ...(state.deps.hashProxyFileHandle && { hashHandle: state.deps.hashProxyFileHandle }),
  });
  const stillValid =
    state.isActive() &&
    !state.signal.aborted &&
    findActiveSessionAsset(state, asset.id)?.sha256 === asset.sha256;
  if (stillValid && result.status === 'ok') {
    const currentEntry = state.videoProxies.get(asset.id);
    if (
      currentEntry &&
      currentEntry.state.sourceSha256 === asset.sha256 &&
      currentEntry.index?.proxySha256 === expectedSha256
    ) {
      state.verifiedProxies.set(asset.id, {
        sourceSha256: asset.sha256,
        proxySha256: expectedSha256,
        ...result.identity,
      });
    }
  }
  return result;
}

async function verifyProxyContentHash(
  state: MediaSessionState,
  input: ProxyContentHashInput,
): Promise<ProxyHashCheckResult> {
  const { asset, expectedSha256, identity, force = false, requestSignal } = input;
  if (!force) {
    const cached = state.verifiedProxies.get(asset.id);
    if (
      cached &&
      cached.sourceSha256 === asset.sha256 &&
      cached.proxySha256 === expectedSha256 &&
      sameFileIdentity(cached, identity)
    ) {
      return { status: 'ok', identity: cached };
    }
  }
  state.signal.throwIfAborted();
  requestSignal?.throwIfAborted();
  const key = `${asset.id}:${expectedSha256}:${fileIdentityKey(identity)}`;
  let shared = state.inFlightProxyHashes.get(key);
  if (!shared) {
    const taskRef: { current?: Promise<ProxyHashCheckResult> } = {};
    const run = runSharedProxyHashCheck(state, input).finally(() => {
      if (taskRef.current && state.inFlightProxyHashes.get(key) === taskRef.current) {
        state.inFlightProxyHashes.delete(key);
      }
    });
    taskRef.current = run;
    void run.catch(() => {});
    state.inFlightProxyHashes.set(key, run);
    shared = run;
  }
  const result = await awaitWithAbort(shared, requestSignal);
  updateProxyVerificationCache(state, input, result);
  return result;
}

function reloadProxyCandidateFromDisk(
  state: MediaSessionState,
  asset: AssetRecord,
  entry: VideoProxyEntry,
  attempt: number,
): ReloadProxyResult {
  const readReady = state.deps.readReadyVideoProxy ?? readReadyVideoProxy;
  let verified: ReturnType<typeof readReadyVideoProxy>;
  try {
    verified = readReady(state.editor.repo.directory, asset, { allowLegacyWithoutHash: true });
  } catch (error) {
    const classified = classifyProxyFsError(error);
    if (classified.kind === 'changed') {
      return attempt === 0
        ? { status: 'retry' }
        : { status: 'transient', reason: classified.reason };
    }
    if (classified.kind === 'transient') return { status: 'transient', reason: classified.reason };
    return { status: 'corrupt', reason: classified.reason };
  }
  if (
    !verified ||
    verified.proxyPath !== entry.proxyPath ||
    verified.index.sourceSha256 !== asset.sha256
  ) {
    return { status: 'corrupt', reason: '视频代理缓存缺失或已损坏' };
  }
  const nextProxy = inspectProxyFileIdentity(verified.proxyPath);
  if (nextProxy.status === 'transient') return { status: 'transient', reason: nextProxy.reason };
  const nextIndex = inspectProxyFileIdentity(verified.indexPath);
  if (nextIndex.status === 'transient') return { status: 'transient', reason: nextIndex.reason };
  if (nextProxy.status !== 'ok' || nextIndex.status !== 'ok') {
    return { status: 'corrupt', reason: '视频代理缓存缺失或已损坏' };
  }
  return {
    status: 'ok',
    candidate: {
      proxyPath: verified.proxyPath,
      indexPath: verified.indexPath,
      index: verified.index,
      proxyIdentity: nextProxy.identity,
      indexIdentity: nextIndex.identity,
    },
  };
}

function resolveCandidateForAttempt(
  state: MediaSessionState,
  asset: AssetRecord,
  entry: VideoProxyEntry,
  options: { attempt: number; allowFailedEntry: boolean },
): ReloadProxyResult {
  if (!entry.proxyPath || !entry.index)
    return { status: 'corrupt', reason: '视频代理缓存缺失或已损坏' };
  const currentProxy = inspectProxyFileIdentity(entry.proxyPath);
  if (currentProxy.status === 'transient')
    return { status: 'transient', reason: currentProxy.reason };
  const currentIndex = entry.indexPath ? inspectProxyFileIdentity(entry.indexPath) : undefined;
  if (currentIndex?.status === 'transient')
    return { status: 'transient', reason: currentIndex.reason };
  const proxyIdentity = currentProxy.status === 'ok' ? currentProxy.identity : undefined;
  const indexIdentity = currentIndex?.status === 'ok' ? currentIndex.identity : undefined;
  if (
    options.attempt === 0 &&
    !options.allowFailedEntry &&
    isProxyEntryIdentityUnchanged(entry, proxyIdentity, indexIdentity)
  ) {
    return {
      status: 'ok',
      candidate: {
        proxyPath: entry.proxyPath,
        indexPath: entry.indexPath,
        index: entry.index,
        proxyIdentity,
        indexIdentity,
      },
    };
  }
  return reloadProxyCandidateFromDisk(state, asset, entry, options.attempt);
}

async function runProxyVerificationAttempt(
  state: MediaSessionState,
  asset: AssetRecord,
  entry: VideoProxyEntry,
  options: {
    attempt: number;
    allowFailedEntry: boolean;
    forceHashCheck: boolean;
    requestSignal?: AbortSignal | undefined;
  },
): Promise<ReadyProxyResolution | { status: 'retry' }> {
  const resolved = resolveCandidateForAttempt(state, asset, entry, options);
  if (resolved.status !== 'ok') return resolved;
  const { proxyPath, indexPath, index, proxyIdentity, indexIdentity } = resolved.candidate;
  if (!index.proxySha256) return { status: 'upgrade_needed' };
  if (!proxyIdentity || !indexPath || !indexIdentity) {
    return { status: 'corrupt', reason: '视频代理缓存缺失或已损坏' };
  }
  const hashCheck = await verifyProxyContentHash(state, {
    asset,
    proxyPath,
    expectedSha256: index.proxySha256,
    expectedSizeBytes: index.proxySizeBytes,
    identity: proxyIdentity,
    force: options.forceHashCheck || options.attempt > 0,
    requestSignal: options.requestSignal,
    expectedEntry: entry,
  });
  if (hashCheck.status === 'changed') {
    return options.attempt === 0
      ? { status: 'retry' }
      : { status: 'transient', reason: hashCheck.reason };
  }
  if (hashCheck.status !== 'ok') return hashCheck;
  const ok: Extract<ReadyProxyResolution, { status: 'ok' }> = {
    status: 'ok',
    proxyPath,
    indexPath,
    index,
    proxyIdentity: hashCheck.identity,
    indexIdentity,
  };
  if (!options.allowFailedEntry) refreshVerifiedProxyEntry(state, asset, entry, ok);
  return ok;
}

/** 校验已就绪代理条目是否仍与磁盘文件身份及内容指纹一致，校验期间身份变化自动重查一次。 */
export async function resolveReadyProxyEntry(
  state: MediaSessionState,
  asset: AssetRecord,
  entry: VideoProxyEntry,
  options?: ResolveReadyProxyOptions,
): Promise<ReadyProxyResolution> {
  const allowFailedEntry = options?.allowFailedEntry ?? false;
  const statusMismatch = entry.state.status !== (allowFailedEntry ? 'failed' : 'ready');
  if (
    statusMismatch ||
    entry.state.sourceSha256 !== asset.sha256 ||
    !entry.proxyPath ||
    !entry.index
  ) {
    return { status: 'corrupt', reason: '视频代理缓存缺失或已损坏' };
  }
  const base = {
    allowFailedEntry,
    forceHashCheck: options?.forceHashCheck ?? false,
    requestSignal: options?.requestSignal,
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await runProxyVerificationAttempt(state, asset, entry, { ...base, attempt });
    if (result.status !== 'retry') return result;
  }
  return { status: 'transient', reason: '视频代理文件在校验期间发生变化' };
}
