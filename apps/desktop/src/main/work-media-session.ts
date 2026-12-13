import { lstatSync, rmSync } from 'node:fs';
import {
  type AssetRecord,
  type VideoProxyIndex,
  type VideoProxyState,
  type WorkDocument,
} from '@linetest/contracts';
import { workPath } from './acp-policy.js';
import {
  hashFileHandle,
  openRegisteredAssetForRead,
  sameFileIdentity,
  type FileIdentity,
} from './asset-ingest.js';
import { openProxyFileForRead, type MediaStreamResolution } from './media-protocol.js';
import {
  classifyProxyFsError,
  ensureVideoProxy,
  readReadyVideoProxy,
  verifyVideoProxyFileHash,
  type ProxyHashCheckResult,
  type SourceIdentityVerificationResult,
} from './proxy-manager.js';
import type { WorkEditor } from './work-editor.js';

/** 代理因暂时性系统错误（EMFILE/EIO/EACCES 等）置为 failed 后，安排一次延迟自动重新校验的等待时长（毫秒）。 */
export const PROXY_TRANSIENT_RETRY_MS = 15_000;

/** 原件流式读取已核验通过的指纹与物理身份缓存条目。 */
interface VerifiedAssetIdentity extends FileIdentity {
  readonly sha256: string;
}
/** 代理视频已通过内容 SHA-256 核验的物理身份缓存条目。 */
interface VerifiedProxyIdentity extends FileIdentity {
  readonly sourceSha256: string;
  readonly proxySha256: string;
}
/** 校验已就绪代理条目后的分类结果。 */
type ReadyProxyResolution =
  | {
      status: 'ok';
      proxyPath: string;
      indexPath: string;
      index: VideoProxyIndex;
      proxyIdentity: FileIdentity;
      indexIdentity: FileIdentity;
    }
  | { status: 'upgrade_needed' }
  | { status: 'corrupt'; reason: string }
  | { status: 'transient'; reason: string };
interface VideoProxyEntry {
  state: VideoProxyState;
  proxyPath?: string;
  indexPath?: string;
  index?: VideoProxyIndex;
  proxyIdentity?: FileIdentity;
  indexIdentity?: FileIdentity;
}

function fileIdentityKey(identity: FileIdentity): string {
  return `${identity.dev}:${identity.ino}:${identity.size}:${identity.mtimeNs}:${identity.ctimeNs}`;
}

/** 等待共享 Promise 的同时响应单个调用方的取消信号，且不中止被等待的共享任务本身。 */
export function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/**
 * 读取代理视频或索引文件的 lstat 物理身份五元组（含 ctimeNs），并区分缺失/非法文件与暂时性/权限类错误。
 */
function inspectProxyFileIdentity(
  filePath: string,
):
  | { status: 'ok'; identity: FileIdentity }
  | { status: 'corrupt' }
  | { status: 'transient'; reason: string } {
  try {
    const stat = lstatSync(filePath, { bigint: true, throwIfNoEntry: false });
    if (!stat?.isFile() || stat.nlink !== 1n) return { status: 'corrupt' };
    return {
      status: 'ok',
      identity: {
        dev: stat.dev,
        ino: stat.ino,
        size: stat.size,
        mtimeNs: stat.mtimeNs,
        ctimeNs: stat.ctimeNs,
      },
    };
  } catch (error) {
    const classified = classifyProxyFsError(error);
    if (classified.kind === 'transient' || classified.kind === 'changed') {
      return { status: 'transient', reason: classified.reason };
    }
    return { status: 'corrupt' };
  }
}

/** 剥离可能包含本机路径的代理错误文本，确保快照与界面不泄露磁盘路径。 */
function sanitizeProxyReason(raw: unknown, fallback = '视频代理生成失败'): string {
  const text = (raw instanceof Error ? raw.message : typeof raw === 'string' ? raw : '').trim();
  if (!text || /[/\\]/.test(text) || /[A-Za-z]:/.test(text)) return fallback;
  return text;
}

/** 单个打开作品的媒体访问依赖；测试可注入代理生成、哈希与只读打开替身。 */
export interface WorkMediaSessionDeps {
  ensureVideoProxy?: typeof ensureVideoProxy;
  readReadyVideoProxy?: typeof readReadyVideoProxy;
  hashFileHandle?: typeof hashFileHandle;
  hashProxyFileHandle?: typeof hashFileHandle;
  openProxyFileForRead?: typeof openProxyFileForRead;
}

/**
 * 单个打开作品的媒体访问状态：720p 视频代理表、原件与代理的内容指纹身份缓存、在途哈希去重、
 * 暂时性错误延迟复核与坏损自愈，以及供只读媒体协议使用的原件/代理流解析。
 * 生命周期与作品打开期一致：`isActive()` 为假或 `signal` 中止后，所有异步结果都不得再写入状态或广播。
 */
export class WorkMediaSession {
  /** 标记编辑器当前可能处于试看态；仅进入 review_card(preview) 时置 true，观测到 base 态即归 false。 */
  mayHavePreview = false;
  private proxyQueue: Promise<void> = Promise.resolve();
  private readonly videoProxies = new Map<string, VideoProxyEntry>();
  /** 本次打开作品期间已通过同句柄 SHA-256 核验的素材身份缓存，键为素材 ID。 */
  private readonly verifiedAssets = new Map<string, VerifiedAssetIdentity>();
  /** 原件流式 SHA-256 与登记指纹不符的负缓存，键为素材 ID；同身份直接拒绝，身份或登记变更后失效。 */
  private readonly rejectedAssets = new Map<string, VerifiedAssetIdentity>();
  /** 正在进行的原件流式哈希在途去重表，键为“素材 ID + sha256 + 物理身份五元组”，随 signal 中止。 */
  private readonly inFlightAssetHashes = new Map<
    string,
    Promise<SourceIdentityVerificationResult>
  >();
  /** 本次打开作品期间已通过内容 SHA-256 核验的代理文件身份缓存，键为素材 ID。 */
  private readonly verifiedProxies = new Map<string, VerifiedProxyIdentity>();
  /** 正在进行的代理流式哈希在途去重表，键为“素材 ID + proxySha256 + 物理身份五元组”，随 signal 中止。 */
  private readonly inFlightProxyHashes = new Map<string, Promise<ProxyHashCheckResult>>();
  /** 正在处理中的代理解码失败上报去重集合（键为素材 ID），防止并发重复上报放大并行哈希。 */
  private readonly inFlightProxyDecodeReports = new Set<string>();
  /** 暂时性代理错误后安排的一次性延迟复核定时器表（键为素材 ID），关闭或切换作品时全部清理。 */
  private readonly proxyTransientRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** 记录代理坏损后已自动重试过的“素材 ID + sha256”键，每个组合最多自动重试 1 次。 */
  private readonly proxyAutoRetries = new Set<string>();
  /** 对账重入保护标志，防止对账直接或间接递归触发自身。 */
  private reconcilingProxies = false;
  /** 上次完成代理对账时的正式作品引用与试看卡 ID，未变化时直接跳过重复对账。 */
  private lastReconciled?: { work: WorkDocument; previewCardId: string | undefined };

  constructor(
    private readonly editor: WorkEditor,
    /** 作品关闭或切换时中止，共享哈希与代理生成随之停止。 */
    private readonly signal: AbortSignal,
    /** 宿主未关闭且本会话仍属于当前打开作品。 */
    private readonly isActive: () => boolean,
    private readonly broadcast: () => void,
    /** 任务真正开始执行时读取，排队期间的路径修改对未开始任务生效。 */
    private readonly ffmpegPath: () => string | undefined,
    private readonly deps: WorkMediaSessionDeps = {},
  ) {}

  /** 素材后台理解在各计算阶段前让已排队的预览代理先完成；关闭作品时取消等待。 */
  waitForVideoProxies(signal: AbortSignal) {
    return awaitWithAbort(this.proxyQueue, signal);
  }

  /** 只输出与当前作品（含试看投影）登记指纹一致的代理状态，供工作台快照使用。 */
  proxyStates(work: WorkDocument | undefined): Record<string, VideoProxyState> {
    if (!work) return {};
    const assetsById = new Map(work.assets.map((asset) => [asset.id, asset]));
    const proxies: Record<string, VideoProxyState> = {};
    for (const [assetId, entry] of this.videoProxies) {
      const asset = assetsById.get(assetId);
      if (asset?.kind === 'video' && asset.sha256 === entry.state.sourceSha256) {
        proxies[assetId] = entry.state;
      }
    }
    return proxies;
  }
  /** 收集当前正式作品与试看投影中的全部视频素材（按素材 ID 去重，试看投影优先覆盖同 ID）。仅在可能处于试看态时调用 editor.view()。 */
  private collectActiveVideoAssets(): {
    videos: Map<string, AssetRecord>;
    previewCardId: string | undefined;
  } {
    const { editor } = this;
    const videos = new Map<string, AssetRecord>();
    for (const asset of editor.repo.work.assets) {
      if (asset.kind === 'video') videos.set(asset.id, asset);
    }
    let previewCardId: string | undefined;
    if (this.mayHavePreview) {
      try {
        const view = editor.view();
        if (view.status === 'preview') {
          previewCardId = view.cardId ?? view.planId;
          for (const asset of view.work.assets) {
            if (asset.kind === 'video') videos.set(asset.id, asset);
          }
        } else {
          this.mayHavePreview = false;
        }
      } catch {
        // 试看投影暂时无效时回退正式作品清单，避免阻塞广播与状态同步。
      }
    }
    return { videos, previewCardId };
  }
  /**
   * 将视频代理状态表与当前作品（含试看投影）的视频素材集合对账：
   * 缺失或 sha256 已变更的视频素材入队补生成；试看结束或撤销后暂时不在当前集合中的代理条目保留（getSnapshot 只输出当前集合，避免重做/再次试看重复入队）。
   * 按 repo.work 引用与试看卡 ID 记忆上次对账结果，未变化时跳过重复对账；内建重入保护，严禁递归触发自身。
   */
  reconcileVideoProxies(notify = true, force = false) {
    if (!this.isActive() || this.signal.aborted || this.reconcilingProxies) {
      return;
    }
    const baseWork = this.editor.repo.work;
    if (
      !force &&
      !this.mayHavePreview &&
      this.lastReconciled &&
      this.lastReconciled.work === baseWork &&
      this.lastReconciled.previewCardId === undefined
    ) {
      return;
    }
    this.reconcilingProxies = true;
    let changed = false;
    try {
      const { videos: activeVideos, previewCardId } = this.collectActiveVideoAssets();
      if (
        !force &&
        this.lastReconciled &&
        this.lastReconciled.work === baseWork &&
        this.lastReconciled.previewCardId === previewCardId
      ) {
        return;
      }
      for (const [assetId, cached] of [...this.verifiedAssets]) {
        const active = activeVideos.get(assetId);
        if (active && active.sha256 !== cached.sha256) {
          this.verifiedAssets.delete(assetId);
        }
      }
      for (const [assetId, cached] of [...this.rejectedAssets]) {
        const active = activeVideos.get(assetId);
        if (active && active.sha256 !== cached.sha256) {
          this.rejectedAssets.delete(assetId);
        }
      }
      for (const [assetId, cached] of [...this.verifiedProxies]) {
        const active = activeVideos.get(assetId);
        if (!active || active.sha256 !== cached.sourceSha256) {
          this.verifiedProxies.delete(assetId);
        }
      }
      for (const asset of activeVideos.values()) {
        const existing = this.videoProxies.get(asset.id);
        if (!existing || existing.state.sourceSha256 !== asset.sha256) {
          this.prepareVideoProxy(asset, false);
          changed = true;
        }
      }
      this.lastReconciled = { work: baseWork, previewCardId };
    } finally {
      this.reconcilingProxies = false;
    }
    if (notify && changed && this.isActive()) {
      this.broadcast();
    }
  }
  /** 仅删除当前作品 `.linetest/proxies/` 下本素材 sha256 前缀命名的代理视频与索引文件，失败不抛出。 */
  private removeProxyCacheFiles(directory: string, sourceSha256: string) {
    const stem = `.linetest/proxies/${sourceSha256.slice(0, 16)}`;
    for (const rel of [`${stem}.720p.mp4`, `${stem}.index.json`]) {
      try {
        rmSync(workPath(directory, rel), { force: true });
      } catch {
        // 清理损坏或无权限的旧代理文件失败时不阻断自愈重试。
      }
    }
  }
  /**
   * 共享原件流式 SHA-256 核验（带正/负缓存与在途去重）：
   * 同一“素材 ID + sha256 + 物理身份五元组”的并发请求与代理生成复用同一独立句柄哈希任务；
   * 共享哈希仅随 this.signal（作品关闭/切换）中止，单个请求中止只停止等待而不打断共享哈希。
   */
  async verifyAssetIdentity(
    asset: AssetRecord,
    identity: FileIdentity,
    requestSignal?: AbortSignal,
  ): Promise<SourceIdentityVerificationResult> {
    const cached = this.verifiedAssets.get(asset.id);
    if (cached && cached.sha256 === asset.sha256 && sameFileIdentity(cached, identity)) {
      return 'verified';
    }
    const rejected = this.rejectedAssets.get(asset.id);
    if (rejected && rejected.sha256 === asset.sha256 && sameFileIdentity(rejected, identity)) {
      return 'mismatch';
    }
    this.signal.throwIfAborted();
    requestSignal?.throwIfAborted();
    const key = `${asset.id}:${asset.sha256}:${fileIdentityKey(identity)}`;
    let shared = this.inFlightAssetHashes.get(key);
    if (!shared) {
      const runHash = this.deps.hashFileHandle ?? hashFileHandle;
      const taskRef: { current?: Promise<SourceIdentityVerificationResult> } = {};
      const run = (async (): Promise<SourceIdentityVerificationResult> => {
        try {
          const hashFile = await openRegisteredAssetForRead(this.editor.repo.directory, asset);
          try {
            if (!sameFileIdentity(hashFile.identity, identity)) return 'changed';
            const digest = await runHash(hashFile.handle, this.signal);
            const statAfter = await hashFile.handle.stat({ bigint: true });
            const identityAfter: FileIdentity = {
              dev: statAfter.dev,
              ino: statAfter.ino,
              size: statAfter.size,
              mtimeNs: statAfter.mtimeNs,
              ctimeNs: statAfter.ctimeNs,
            };
            if (!sameFileIdentity(identity, identityAfter)) return 'changed';
            const stillValid =
              this.isActive() &&
              !this.signal.aborted &&
              this.findActiveAsset(asset.id)?.sha256 === asset.sha256;
            if (digest !== asset.sha256) {
              if (stillValid) {
                this.verifiedAssets.delete(asset.id);
                this.rejectedAssets.set(asset.id, { sha256: asset.sha256, ...identity });
              }
              return 'mismatch';
            }
            if (stillValid) {
              this.rejectedAssets.delete(asset.id);
              this.verifiedAssets.set(asset.id, { sha256: asset.sha256, ...identity });
            }
            return 'verified';
          } finally {
            await hashFile.handle.close().catch(() => {});
          }
        } finally {
          if (taskRef.current && this.inFlightAssetHashes.get(key) === taskRef.current) {
            this.inFlightAssetHashes.delete(key);
          }
        }
      })();
      taskRef.current = run;
      // 所有请求提前中止时后台共享哈希可能随作品关闭拒绝，挂载空 catch 防止 unhandledRejection。
      void run.catch(() => {});
      this.inFlightAssetHashes.set(key, run);
      shared = run;
    }
    return awaitWithAbort(shared, requestSignal);
  }
  /** 清理单个素材挂起的暂时性代理错误延迟复核定时器。 */
  private clearProxyTransientRetryTimer(assetId: string) {
    const timer = this.proxyTransientRetryTimers.get(assetId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.proxyTransientRetryTimers.delete(assetId);
    }
  }
  /** 作品关闭或切换时清理该作品全部暂时性代理错误延迟复核定时器。 */
  clearAllProxyTransientRetryTimers() {
    for (const timer of this.proxyTransientRetryTimers.values()) {
      clearTimeout(timer);
    }
    this.proxyTransientRetryTimers.clear();
  }
  /**
   * 代理视频内容 SHA-256 核验（按物理身份五元组缓存并去重在途任务）：
   * - 每个作品会话首次使用代理前至少校验一次内容指纹；
   * - 同一物理身份命中缓存直接放行；文件身份变化或 force=true（渲染层上报解码失败）时跳过缓存重新校验；
   * - force 校验同样进入在途去重表，同 key 的后续请求（不论 force 与否）复用进行中的任务，且不在开始时清空缓存，改为以校验结果覆盖缓存；
   * - 仅缺失、非独立普通文件、大小/指纹不符归类为 corrupt，校验期间身份变化归类为 changed，EMFILE/EACCES/EIO 归类为 transient 且绝不删文件。
   */
  private async verifyProxyContentHash(
    asset: AssetRecord,
    proxyPath: string,
    expectedSha256: string,
    expectedSizeBytes: number,
    identity: FileIdentity,
    options?: {
      force?: boolean | undefined;
      requestSignal?: AbortSignal | undefined;
      expectedEntry?: VideoProxyEntry | undefined;
    },
  ): Promise<ProxyHashCheckResult> {
    const force = options?.force ?? false;
    const requestSignal = options?.requestSignal;
    const expectedEntry = options?.expectedEntry;
    if (!force) {
      const cached = this.verifiedProxies.get(asset.id);
      if (
        cached &&
        cached.sourceSha256 === asset.sha256 &&
        cached.proxySha256 === expectedSha256 &&
        sameFileIdentity(cached, identity)
      ) {
        return { status: 'ok', identity: cached };
      }
    }
    this.signal.throwIfAborted();
    requestSignal?.throwIfAborted();
    const key = `${asset.id}:${expectedSha256}:${fileIdentityKey(identity)}`;
    let shared = this.inFlightProxyHashes.get(key);
    if (!shared) {
      const taskRef: { current?: Promise<ProxyHashCheckResult> } = {};
      const run = (async (): Promise<ProxyHashCheckResult> => {
        try {
          const result = await verifyVideoProxyFileHash(
            proxyPath,
            expectedSha256,
            expectedSizeBytes,
            {
              signal: this.signal,
              ...(this.deps.hashProxyFileHandle && {
                hashHandle: this.deps.hashProxyFileHandle,
              }),
            },
          );
          const stillValid =
            this.isActive() &&
            !this.signal.aborted &&
            this.findActiveAsset(asset.id)?.sha256 === asset.sha256;
          if (stillValid && result.status === 'ok') {
            const currentEntry = this.videoProxies.get(asset.id);
            if (
              currentEntry &&
              currentEntry.state.sourceSha256 === asset.sha256 &&
              currentEntry.index?.proxySha256 === expectedSha256
            ) {
              this.verifiedProxies.set(asset.id, {
                sourceSha256: asset.sha256,
                proxySha256: expectedSha256,
                ...result.identity,
              });
            }
          }
          return result;
        } finally {
          if (taskRef.current && this.inFlightProxyHashes.get(key) === taskRef.current) {
            this.inFlightProxyHashes.delete(key);
          }
        }
      })();
      taskRef.current = run;
      void run.catch(() => {});
      this.inFlightProxyHashes.set(key, run);
      shared = run;
    }
    const result = await awaitWithAbort(shared, requestSignal);
    const callerEntryMatches =
      this.isActive() &&
      !this.signal.aborted &&
      this.findActiveAsset(asset.id)?.sha256 === asset.sha256 &&
      (!expectedEntry || this.videoProxies.get(asset.id) === expectedEntry);
    if (callerEntryMatches) {
      if (result.status === 'ok') {
        this.verifiedProxies.set(asset.id, {
          sourceSha256: asset.sha256,
          proxySha256: expectedSha256,
          ...result.identity,
        });
      } else if (result.status === 'corrupt') {
        this.verifiedProxies.delete(asset.id);
      }
    }
    return result;
  }
  /**
   * 校验已就绪代理条目是否仍与磁盘文件身份及内容指纹一致：
   * - 代理与索引文件的 lstat 五元组未变且本会话已校验过内容哈希时直接复用内存索引；
   * - 身份变化时必须先重读索引（含区分缺 proxySha256 的旧版索引）并重新校验代理内容 SHA-256，校验通过后才能更新内存身份；
   * - 校验期间遇文件身份变化（changed）时自动重查一次；连续两次 changed 按暂时性错误处理，不删文件也不消耗重试额度；
   * - 区分升级（缺 proxySha256）、损坏（corrupt）与暂时性/权限错误（transient，绝不删文件）。
   */
  private async resolveReadyProxyEntry(
    asset: AssetRecord,
    entry: VideoProxyEntry,
    options?: {
      forceHashCheck?: boolean | undefined;
      requestSignal?: AbortSignal | undefined;
      allowFailedEntry?: boolean | undefined;
    },
  ): Promise<ReadyProxyResolution> {
    const allowFailedEntry = options?.allowFailedEntry ?? false;
    const expectedStatus = allowFailedEntry ? 'failed' : 'ready';
    if (
      entry.state.status !== expectedStatus ||
      entry.state.sourceSha256 !== asset.sha256 ||
      !entry.proxyPath ||
      !entry.index
    ) {
      return { status: 'corrupt', reason: '视频代理缓存缺失或已损坏' };
    }
    const directory = this.editor.repo.directory;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const forceHashCheck = (options?.forceHashCheck ?? false) || attempt > 0;
      const currentProxyIdRes = inspectProxyFileIdentity(entry.proxyPath);
      if (currentProxyIdRes.status === 'transient') {
        return { status: 'transient', reason: currentProxyIdRes.reason };
      }
      const currentIndexIdRes = entry.indexPath
        ? inspectProxyFileIdentity(entry.indexPath)
        : undefined;
      if (currentIndexIdRes?.status === 'transient') {
        return { status: 'transient', reason: currentIndexIdRes.reason };
      }

      let targetProxyPath = entry.proxyPath;
      let targetIndexPath = entry.indexPath;
      let targetIndex = entry.index;
      let targetProxyIdentity =
        currentProxyIdRes.status === 'ok' ? currentProxyIdRes.identity : undefined;
      let targetIndexIdentity =
        currentIndexIdRes?.status === 'ok' ? currentIndexIdRes.identity : undefined;

      const identityUnchanged =
        attempt === 0 &&
        !allowFailedEntry &&
        entry.indexPath !== undefined &&
        entry.proxyIdentity !== undefined &&
        entry.indexIdentity !== undefined &&
        targetProxyIdentity !== undefined &&
        targetIndexIdentity !== undefined &&
        sameFileIdentity(targetProxyIdentity, entry.proxyIdentity) &&
        sameFileIdentity(targetIndexIdentity, entry.indexIdentity) &&
        Number(targetProxyIdentity.size) === entry.index.proxySizeBytes;

      if (!identityUnchanged) {
        const readReady = this.deps.readReadyVideoProxy ?? readReadyVideoProxy;
        let verified: ReturnType<typeof readReadyVideoProxy>;
        try {
          verified = readReady(directory, asset, { allowLegacyWithoutHash: true });
        } catch (error) {
          const classified = classifyProxyFsError(error);
          if (classified.kind === 'changed') {
            if (attempt === 0) continue;
            return { status: 'transient', reason: classified.reason };
          }
          if (classified.kind === 'transient') {
            return { status: 'transient', reason: classified.reason };
          }
          return { status: 'corrupt', reason: classified.reason };
        }
        if (
          !verified ||
          verified.proxyPath !== entry.proxyPath ||
          verified.index.sourceSha256 !== asset.sha256
        ) {
          return { status: 'corrupt', reason: '视频代理缓存缺失或已损坏' };
        }
        const nextProxyIdRes = inspectProxyFileIdentity(verified.proxyPath);
        if (nextProxyIdRes.status === 'transient') {
          return { status: 'transient', reason: nextProxyIdRes.reason };
        }
        const nextIndexIdRes = inspectProxyFileIdentity(verified.indexPath);
        if (nextIndexIdRes.status === 'transient') {
          return { status: 'transient', reason: nextIndexIdRes.reason };
        }
        if (nextProxyIdRes.status !== 'ok' || nextIndexIdRes.status !== 'ok') {
          return { status: 'corrupt', reason: '视频代理缓存缺失或已损坏' };
        }
        targetProxyPath = verified.proxyPath;
        targetIndexPath = verified.indexPath;
        targetIndex = verified.index;
        targetProxyIdentity = nextProxyIdRes.identity;
        targetIndexIdentity = nextIndexIdRes.identity;
      }

      if (!targetIndex.proxySha256) {
        return { status: 'upgrade_needed' };
      }
      if (!targetProxyIdentity || !targetIndexPath || !targetIndexIdentity) {
        return { status: 'corrupt', reason: '视频代理缓存缺失或已损坏' };
      }

      const hashCheck = await this.verifyProxyContentHash(
        asset,
        targetProxyPath,
        targetIndex.proxySha256,
        targetIndex.proxySizeBytes,
        targetProxyIdentity,
        {
          force: forceHashCheck,
          requestSignal: options?.requestSignal,
          expectedEntry: entry,
        },
      );
      if (hashCheck.status === 'changed') {
        if (attempt === 0) continue;
        return { status: 'transient', reason: hashCheck.reason };
      }
      if (hashCheck.status === 'transient') {
        return { status: 'transient', reason: hashCheck.reason };
      }
      if (hashCheck.status === 'corrupt') {
        return { status: 'corrupt', reason: hashCheck.reason };
      }

      // 仅在内容指纹校验通过且仍为同一代就绪条目时刷新内存条目与物理身份，防止旧代或损坏代理覆盖原身份。
      if (!allowFailedEntry && this.videoProxies.get(asset.id) === entry) {
        entry.indexPath = targetIndexPath;
        entry.index = targetIndex;
        entry.proxyIdentity = hashCheck.identity;
        entry.indexIdentity = targetIndexIdentity;
        entry.state = {
          status: 'ready',
          sourceSha256: asset.sha256,
          sourceWidthPx: targetIndex.sourceWidthPx,
          sourceHeightPx: targetIndex.sourceHeightPx,
          frameCount: targetIndex.sourceFrameTicks.length,
        };
      }
      return {
        status: 'ok',
        proxyPath: targetProxyPath,
        indexPath: targetIndexPath,
        index: targetIndex,
        proxyIdentity: hashCheck.identity,
        indexIdentity: targetIndexIdentity,
      };
    }

    return { status: 'transient', reason: '视频代理文件在校验期间发生变化' };
  }
  /**
   * 代理就绪条目在确认缺失、索引损坏或内容哈希不符时将其置为 failed（不含路径）并广播，
   * 并在本次打开作品期间对同一素材 + sha256 最多自动重试入队 1 次，防止死循环。
   * 必须核对当前条目与 expectedEntry 为同一代，防止旧代异步结果误伤新生成的代理。
   */
  private handleProxyCorruption(asset: AssetRecord, expectedEntry: VideoProxyEntry) {
    if (!this.isActive() || this.signal.aborted) return;
    const currentEntry = this.videoProxies.get(asset.id);
    if (
      !currentEntry ||
      currentEntry !== expectedEntry ||
      currentEntry.state.status !== 'ready' ||
      currentEntry.state.sourceSha256 !== asset.sha256
    ) {
      return;
    }
    this.clearProxyTransientRetryTimer(asset.id);
    this.verifiedProxies.delete(asset.id);
    this.videoProxies.set(asset.id, {
      state: {
        status: 'failed',
        sourceSha256: asset.sha256,
        reason: '视频代理缓存缺失或已损坏',
      },
    });
    this.broadcast();
    const retryKey = `${asset.id}:${asset.sha256}`;
    if (!this.proxyAutoRetries.has(retryKey)) {
      this.proxyAutoRetries.add(retryKey);
      // 重试入队前先删除确认损坏或残缺的代理与索引文件，确保重新生成而非误复用旧缓存。
      this.removeProxyCacheFiles(this.editor.repo.directory, asset.sha256);
      this.prepareVideoProxy(asset, true);
    }
  }
  /**
   * 代理读取遇到 EMFILE/EACCES/EIO 等暂时性或权限类错误时仅置为 failed（带可读原因）并广播，
   * 严禁删除磁盘上的代理缓存文件，也不消耗损坏自动重试次数；
   * 同时安排一次 PROXY_TRANSIENT_RETRY_MS 后的自动重新校验，恢复成功即切回 ready，再次失败保持 failed 且不再重试。
   */
  private handleProxyTransientFailure(
    asset: AssetRecord,
    expectedEntry: VideoProxyEntry,
    reason: string,
  ) {
    if (!this.isActive() || this.signal.aborted) return;
    const currentEntry = this.videoProxies.get(asset.id);
    if (
      !currentEntry ||
      currentEntry !== expectedEntry ||
      currentEntry.state.status !== 'ready' ||
      currentEntry.state.sourceSha256 !== asset.sha256
    ) {
      return;
    }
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
    this.videoProxies.set(asset.id, failedEntry);
    this.broadcast();
    this.scheduleProxyTransientRetry(asset, failedEntry);
  }
  /** 为暂时性失败的代理条目安排一次延迟重新校验；作品关闭/切换或条目被替换时自动取消。 */
  private scheduleProxyTransientRetry(asset: AssetRecord, failedEntry: VideoProxyEntry) {
    this.clearProxyTransientRetryTimer(asset.id);
    if (!this.isActive() || this.signal.aborted) return;
    if (!failedEntry.proxyPath || !failedEntry.index) return;
    const timer = setTimeout(() => {
      if (this.proxyTransientRetryTimers.get(asset.id) === timer) {
        this.proxyTransientRetryTimers.delete(asset.id);
      }
      void this.retryTransientProxyFailure(asset, failedEntry).catch(() => {});
    }, PROXY_TRANSIENT_RETRY_MS);
    this.proxyTransientRetryTimers.set(asset.id, timer);
  }
  /** 暂时性失败延迟到期后执行一次重新校验：成功恢复 ready，再次失败则保持 failed 且不再继续安排重试。 */
  private async retryTransientProxyFailure(
    asset: AssetRecord,
    failedEntry: VideoProxyEntry,
  ): Promise<void> {
    if (!this.isActive() || this.signal.aborted) return;
    if (this.videoProxies.get(asset.id) !== failedEntry) return;
    const latestAsset = this.findActiveAsset(asset.id);
    if (!latestAsset || latestAsset.kind !== 'video' || latestAsset.sha256 !== asset.sha256) {
      return;
    }
    let resolution: ReadyProxyResolution;
    try {
      resolution = await this.resolveReadyProxyEntry(latestAsset, failedEntry, {
        forceHashCheck: true,
        allowFailedEntry: true,
      });
    } catch {
      return;
    }
    if (!this.isActive() || this.signal.aborted) return;
    if (this.videoProxies.get(asset.id) !== failedEntry) return;
    const activeAfter = this.findActiveAsset(asset.id);
    if (!activeAfter || activeAfter.kind !== 'video' || activeAfter.sha256 !== asset.sha256) {
      return;
    }
    if (resolution.status !== 'ok') {
      return;
    }
    this.videoProxies.set(asset.id, {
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
    this.broadcast();
  }
  /** 旧版索引缺少 proxySha256 时走升级重新生成路径，不消耗损坏自动重试次数；须校验同一代 entry。 */
  private handleProxyUpgradeNeeded(asset: AssetRecord, expectedEntry: VideoProxyEntry) {
    if (!this.isActive() || this.signal.aborted) return;
    const currentEntry = this.videoProxies.get(asset.id);
    if (
      !currentEntry ||
      currentEntry !== expectedEntry ||
      currentEntry.state.status !== 'ready' ||
      currentEntry.state.sourceSha256 !== asset.sha256
    ) {
      return;
    }
    this.clearProxyTransientRetryTimer(asset.id);
    this.verifiedProxies.delete(asset.id);
    this.videoProxies.delete(asset.id);
    this.prepareVideoProxy(asset, true);
  }
  /** 按作品串行补生成或复用 720p 视频代理，状态变化通过快照广播推送，作品切换或关闭时自动取消。 */
  private prepareVideoProxy(asset: AssetRecord, notifyPending = true) {
    if (asset.kind !== 'video') return;
    const existing = this.videoProxies.get(asset.id);
    if (
      existing &&
      existing.state.sourceSha256 === asset.sha256 &&
      (existing.state.status === 'ready' || existing.state.status === 'pending')
    ) {
      return;
    }
    this.clearProxyTransientRetryTimer(asset.id);
    this.verifiedProxies.delete(asset.id);
    this.videoProxies.set(asset.id, {
      state: { status: 'pending', sourceSha256: asset.sha256 },
    });
    if (notifyPending && this.isActive()) this.broadcast();
    const runProxy = this.deps.ensureVideoProxy ?? ensureVideoProxy;
    const directory = this.editor.repo.directory;
    const dropStalePending = () => {
      const currentEntry = this.videoProxies.get(asset.id);
      if (
        currentEntry?.state.status === 'pending' &&
        currentEntry.state.sourceSha256 === asset.sha256
      ) {
        this.videoProxies.delete(asset.id);
        this.broadcast();
      }
    };
    const task = this.proxyQueue.then(async () => {
      if (!this.isActive() || this.signal.aborted) return;
      const latest = this.collectActiveVideoAssets().videos.get(asset.id);
      if (!latest || latest.kind !== 'video' || latest.sha256 !== asset.sha256) {
        dropStalePending();
        return;
      }
      const currentEntry = this.videoProxies.get(asset.id);
      if (
        currentEntry?.state.status === 'ready' &&
        currentEntry.state.sourceSha256 === asset.sha256
      ) {
        return;
      }
      try {
        // 任务真正开始执行时再读取当前 FFmpeg 路径，确保排队期间的路径修改对未开始任务生效。
        const result = await runProxy(
          directory,
          latest,
          this.ffmpegPath(),
          this.signal,
          (identity) => {
            if (
              this.isActive() &&
              this.collectActiveVideoAssets().videos.get(asset.id)?.sha256 === asset.sha256
            ) {
              this.rejectedAssets.delete(asset.id);
              this.verifiedAssets.set(asset.id, { sha256: asset.sha256, ...identity });
            }
          },
          (identity, verifySignal) => this.verifyAssetIdentity(latest, identity, verifySignal),
        );
        if (!this.isActive() || this.signal.aborted) return;
        const still = this.collectActiveVideoAssets().videos.get(asset.id);
        if (!still || still.kind !== 'video' || still.sha256 !== asset.sha256) {
          dropStalePending();
          return;
        }
        if (result.status === 'ready') {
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
            this.videoProxies.set(asset.id, failedEntry);
            this.broadcast();
            this.scheduleProxyTransientRetry(latest, failedEntry);
            return;
          }
          const proxyIdentity = proxyIdRes.status === 'ok' ? proxyIdRes.identity : undefined;
          const indexIdentity = indexIdRes.status === 'ok' ? indexIdRes.identity : undefined;
          this.videoProxies.set(asset.id, {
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
        } else {
          this.videoProxies.set(asset.id, {
            state: {
              status: result.status,
              sourceSha256: asset.sha256,
              reason: sanitizeProxyReason(result.reason, '视频代理生成失败'),
            },
          });
        }
        this.broadcast();
      } catch (error) {
        if (!this.isActive() || this.signal.aborted) return;
        const still = this.collectActiveVideoAssets().videos.get(asset.id);
        if (!still || still.kind !== 'video' || still.sha256 !== asset.sha256) {
          dropStalePending();
          return;
        }
        this.videoProxies.set(asset.id, {
          state: {
            status: 'failed',
            sourceSha256: asset.sha256,
            reason: sanitizeProxyReason(error, '视频代理生成失败'),
          },
        });
        this.broadcast();
      }
    });
    this.proxyQueue = task.catch(() => {});
  }
  findActiveAsset(id: string) {
    const registered = this.editor.repo.work.assets.find((item) => item.id === id);
    if (registered) return registered;
    if (!this.mayHavePreview) return undefined;
    const view = this.editor.view();
    if (view.status === 'preview') {
      return view.work.assets.find((item) => item.id === id);
    }
    this.mayHavePreview = false;
    return undefined;
  }

  /** 导入已对原件做过流式 SHA-256 且前后 stat 一致时预热身份缓存，避免首播与代理生成重复整段哈希。 */
  rememberVerifiedAsset(assetId: string, sha256: string, identity: FileIdentity) {
    this.rejectedAssets.delete(assetId);
    this.verifiedAssets.set(assetId, { sha256, ...identity });
  }
  /** FFmpeg 路径变更后清除不可用或失败的代理条目与自动重试记录，使下一次对账按新路径重新生成。 */
  resetUnavailableProxies() {
    for (const [assetId, entry] of [...this.videoProxies]) {
      if (entry.state.status === 'unavailable' || entry.state.status === 'failed') {
        this.clearProxyTransientRetryTimer(assetId);
        this.videoProxies.delete(assetId);
        this.proxyAutoRetries.delete(`${assetId}:${entry.state.sourceSha256}`);
      }
    }
  }
  /**
   * 仅供主进程只读媒体协议解析当前打开作品中的已登记视频素材或其已就绪代理。
   * 原件读取通过共享在途表/正负身份缓存核验 SHA-256，流读取中每块做廉价内存检查，视图/sha256 与 fstat 复核同频节流；
   * 代理读取优先复用磁盘身份未变的缓存索引，校验失败时标记 failed 并广播、返回 not_found 且最多自动重试 1 次。
   */
  async resolveMediaStream(
    kind: 'asset' | 'proxy',
    id: string,
    signal?: AbortSignal,
  ): Promise<MediaStreamResolution> {
    const { editor } = this;
    const { repo } = editor;
    const asset = this.findActiveAsset(id);
    if (!asset) return { status: 'not_found' };
    if (asset.kind !== 'video') return { status: 'forbidden' };

    const checkAssetStillActive = () =>
      this.isActive() && this.findActiveAsset(id)?.sha256 === asset.sha256;

    if (kind === 'asset') {
      try {
        const openedFile = await openRegisteredAssetForRead(repo.directory, asset);
        try {
          const verification = await this.verifyAssetIdentity(asset, openedFile.identity, signal);
          if (verification !== 'verified') {
            await openedFile.handle.close().catch(() => {});
            return { status: 'forbidden' };
          }
          if (!checkAssetStillActive()) {
            await openedFile.handle.close().catch(() => {});
            return { status: 'forbidden' };
          }
          const registeredInBase = repo.work.assets.some(
            (item) => item.id === id && item.sha256 === asset.sha256,
          );
          let lastCheckedWork = repo.work;
          // 每块仅做廉价状态检查（未关闭、未切换及正式作品引用未变）；试看视图与 sha256 复核随 fstat 节流执行。
          const isStillValid = () => {
            if (!this.isActive()) return false;
            if (registeredInBase) {
              if (repo.work === lastCheckedWork) return true;
              if (!checkAssetStillActive()) return false;
              lastCheckedWork = repo.work;
              return true;
            }
            return this.mayHavePreview;
          };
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
                const currentCached = this.verifiedAssets.get(id);
                if (currentCached && sameFileIdentity(currentCached, openedFile.identity)) {
                  this.verifiedAssets.delete(id);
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
        const code =
          error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
        const text = error instanceof Error ? error.message : '';
        if (code === 'ENOENT' || text.includes('素材文件不存在')) return { status: 'not_found' };
        return { status: 'forbidden' };
      }
    }

    const entry = this.videoProxies.get(id);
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
      resolution = await this.resolveReadyProxyEntry(asset, entry, {
        requestSignal: signal,
      });
    } catch {
      return { status: 'forbidden' };
    }
    if (resolution.status === 'transient') {
      this.handleProxyTransientFailure(asset, entry, resolution.reason);
      return { status: 'forbidden' };
    }
    if (resolution.status === 'upgrade_needed') {
      this.handleProxyUpgradeNeeded(asset, entry);
      return { status: 'not_found' };
    }
    if (resolution.status !== 'ok' || resolution.proxyPath !== readyProxyPath) {
      this.handleProxyCorruption(asset, entry);
      return { status: 'not_found' };
    }
    let verified: Extract<ReadyProxyResolution, { status: 'ok' }> = resolution;
    const checkProxyStillActive = () => {
      if (!checkAssetStillActive()) return false;
      const currentEntry = this.videoProxies.get(id);
      return (
        currentEntry === entry &&
        currentEntry.state.status === 'ready' &&
        currentEntry.state.sourceSha256 === asset.sha256 &&
        currentEntry.proxyPath === readyProxyPath
      );
    };
    if (!checkProxyStillActive()) return { status: 'forbidden' };
    const registeredInBase = repo.work.assets.some(
      (item) => item.id === id && item.sha256 === asset.sha256,
    );
    let lastCheckedWork = repo.work;
    const isStillValid = () => {
      if (!this.isActive()) return false;
      const currentEntry = this.videoProxies.get(id);
      if (
        currentEntry !== entry ||
        currentEntry.state.status !== 'ready' ||
        currentEntry.proxyPath !== readyProxyPath
      ) {
        return false;
      }
      if (registeredInBase) {
        if (repo.work === lastCheckedWork) return true;
        if (!checkAssetStillActive()) return false;
        lastCheckedWork = repo.work;
        return true;
      }
      return this.mayHavePreview;
    };
    const openProxy = this.deps.openProxyFileForRead ?? openProxyFileForRead;
    let openedProxy: Awaited<ReturnType<typeof openProxyFileForRead>> | undefined;
    // 打开前或打开期间若发生文件身份变化（如外部 touch），重新校验一次；通过后用新身份重新打开，连续两次变化按暂时性错误处理。
    for (let openAttempt = 0; openAttempt < 2; openAttempt += 1) {
      try {
        const candidate = await openProxy(verified.proxyPath, verified.index.proxySizeBytes);
        if (entry.proxyIdentity && !sameFileIdentity(candidate.identity, entry.proxyIdentity)) {
          await candidate.handle.close().catch(() => {});
          if (openAttempt > 0) {
            this.handleProxyTransientFailure(asset, entry, '读取期间代理文件身份已变化');
            return { status: 'forbidden' };
          }
          let recheck: ReadyProxyResolution;
          try {
            recheck = await this.resolveReadyProxyEntry(asset, entry, {
              forceHashCheck: true,
              requestSignal: signal,
            });
          } catch {
            return { status: 'forbidden' };
          }
          if (recheck.status === 'transient') {
            this.handleProxyTransientFailure(asset, entry, recheck.reason);
            return { status: 'forbidden' };
          }
          if (recheck.status === 'upgrade_needed') {
            this.handleProxyUpgradeNeeded(asset, entry);
            return { status: 'not_found' };
          }
          if (recheck.status !== 'ok' || recheck.proxyPath !== readyProxyPath) {
            this.handleProxyCorruption(asset, entry);
            return { status: 'not_found' };
          }
          if (!checkProxyStillActive()) return { status: 'forbidden' };
          verified = recheck;
          continue;
        }
        openedProxy = candidate;
        break;
      } catch (error) {
        if (signal?.aborted || this.signal.aborted) return { status: 'forbidden' };
        const classified = classifyProxyFsError(error);
        if (classified.kind === 'changed') {
          if (openAttempt > 0) {
            this.handleProxyTransientFailure(asset, entry, classified.reason);
            return { status: 'forbidden' };
          }
          let recheck: ReadyProxyResolution;
          try {
            recheck = await this.resolveReadyProxyEntry(asset, entry, {
              forceHashCheck: true,
              requestSignal: signal,
            });
          } catch {
            return { status: 'forbidden' };
          }
          if (recheck.status === 'transient') {
            this.handleProxyTransientFailure(asset, entry, recheck.reason);
            return { status: 'forbidden' };
          }
          if (recheck.status === 'upgrade_needed') {
            this.handleProxyUpgradeNeeded(asset, entry);
            return { status: 'not_found' };
          }
          if (recheck.status !== 'ok' || recheck.proxyPath !== readyProxyPath) {
            this.handleProxyCorruption(asset, entry);
            return { status: 'not_found' };
          }
          if (!checkProxyStillActive()) return { status: 'forbidden' };
          verified = recheck;
          continue;
        }
        if (classified.kind === 'transient') {
          this.handleProxyTransientFailure(asset, entry, classified.reason);
          return { status: 'forbidden' };
        }
        this.handleProxyCorruption(asset, entry);
        return { status: 'not_found' };
      }
    }
    if (!openedProxy) return { status: 'forbidden' };
    if (!checkProxyStillActive()) {
      await openedProxy.handle.close().catch(() => {});
      return { status: 'forbidden' };
    }
    const activeHandle = openedProxy.handle;
    const activeIdentity = openedProxy.identity;
    const verifyFileUnchanged = async () => {
      if (!checkProxyStillActive()) return false;
      try {
        const stat = await activeHandle.stat({ bigint: true });
        const unchanged =
          stat.isFile() &&
          stat.nlink === 1n &&
          stat.size === activeIdentity.size &&
          stat.mtimeNs === activeIdentity.mtimeNs &&
          stat.ctimeNs === activeIdentity.ctimeNs;
        if (!unchanged) {
          // 流式读取期间身份发生变化时先按内容哈希复核，仅确认损坏才删缓存重试，避免对 touch 或暂态错误误删。
          const recheck = await this.resolveReadyProxyEntry(asset, entry, {
            forceHashCheck: true,
          });
          if (recheck.status === 'corrupt') this.handleProxyCorruption(asset, entry);
          else if (recheck.status === 'transient')
            this.handleProxyTransientFailure(asset, entry, recheck.reason);
          else if (recheck.status === 'upgrade_needed') this.handleProxyUpgradeNeeded(asset, entry);
        }
        return unchanged;
      } catch (error) {
        const classified = classifyProxyFsError(error);
        if (classified.kind === 'transient' || classified.kind === 'changed') {
          this.handleProxyTransientFailure(asset, entry, classified.reason);
        }
        return false;
      }
    };
    return {
      status: 'ok',
      handle: activeHandle,
      mimeType: openedProxy.mimeType,
      sizeBytes: openedProxy.sizeBytes,
      isStillValid,
      verifyFileUnchanged,
    };
  }
  /** 读取已就绪视频代理的 v2 帧映射索引，不包含任何磁盘路径；磁盘校验失败时触发坏损自愈。 */
  async readVideoProxyIndex(id: string): Promise<VideoProxyIndex> {
    const asset = this.findActiveAsset(id);
    if (!asset) throw new Error('素材未登记');
    if (asset.kind !== 'video') throw new Error('预览代理仅适用于视频素材');
    const entry = this.videoProxies.get(id);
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
      const resolution = await this.resolveReadyProxyEntry(asset, entry);
      if (resolution.status === 'transient') {
        this.handleProxyTransientFailure(asset, entry, resolution.reason);
        throw new Error(resolution.reason);
      }
      if (resolution.status === 'upgrade_needed') {
        this.handleProxyUpgradeNeeded(asset, entry);
        throw new Error('视频代理尚未就绪');
      }
      if (resolution.status !== 'ok') {
        this.handleProxyCorruption(asset, entry);
        throw new Error('视频代理尚未就绪');
      }
      resolvedIndex = resolution.index;
    }
    if (!this.isActive() || this.findActiveAsset(id)?.sha256 !== asset.sha256) {
      throw new Error('读取期间作品或素材登记已变更');
    }
    return {
      ...resolvedIndex,
      sourceFrameTicks: [...resolvedIndex.sourceFrameTicks],
    };
  }
  /**
   * 接收渲染进程上报的代理解码永久失败事件：
   * - 仅对已登记且 sourceSha256 一致的就绪视频代理生效，其余静默忽略；
   * - 同一素材的上报在处理期间去重，处理中再来的上报直接返回，避免并发放大哈希开销；
   * - 强制重新校验代理内容哈希：哈希不符走 handleProxyCorruption 删除重建（最多重试 1 次），
   *   哈希一致说明文件未损坏但 Chromium 无法解码，置为 failed（“代理无法在预览中解码”）且不再重建，避免死循环；
   * - 校验遇 EMFILE/EACCES/EIO 等暂时性错误时置为 failed 且保留磁盘文件。
   */
  async reportProxyDecodeFailure(assetId: string, sourceSha256: string): Promise<void> {
    if (!this.isActive() || this.signal.aborted) return;
    const asset = this.findActiveAsset(assetId);
    if (!asset || asset.kind !== 'video' || asset.sha256 !== sourceSha256) return;
    const entry = this.videoProxies.get(assetId);
    if (
      !entry ||
      entry.state.status !== 'ready' ||
      entry.state.sourceSha256 !== sourceSha256 ||
      !entry.proxyPath ||
      !entry.index
    ) {
      return;
    }
    if (this.inFlightProxyDecodeReports.has(assetId)) return;
    this.inFlightProxyDecodeReports.add(assetId);
    try {
      let resolution: ReadyProxyResolution;
      try {
        resolution = await this.resolveReadyProxyEntry(asset, entry, {
          forceHashCheck: true,
        });
      } catch {
        return;
      }
      if (
        !this.isActive() ||
        this.signal.aborted ||
        this.videoProxies.get(assetId) !== entry ||
        entry.state.status !== 'ready' ||
        this.findActiveAsset(assetId)?.sha256 !== sourceSha256
      ) {
        return;
      }
      if (resolution.status === 'corrupt') {
        this.handleProxyCorruption(asset, entry);
        return;
      }
      if (resolution.status === 'upgrade_needed') {
        this.handleProxyUpgradeNeeded(asset, entry);
        return;
      }
      if (resolution.status === 'transient') {
        this.handleProxyTransientFailure(asset, entry, resolution.reason);
        return;
      }
      // 代理文件完整但 Chromium 无法解码：置为 failed 且不删文件、不重新生成，避免死循环。
      this.clearProxyTransientRetryTimer(assetId);
      this.verifiedProxies.delete(assetId);
      this.videoProxies.set(assetId, {
        state: {
          status: 'failed',
          sourceSha256,
          reason: '代理无法在预览中解码',
        },
      });
      this.broadcast();
    } finally {
      this.inFlightProxyDecodeReports.delete(assetId);
    }
  }
}
