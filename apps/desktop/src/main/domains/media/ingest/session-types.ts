import { lstatSync } from 'node:fs';
import type {
  AssetRecord,
  VideoProxyIndex,
  VideoProxyState,
  WorkDocument,
} from '@linetest/contracts';
import type { WorkEditorReadPort } from '../../../infra/editor-ports.js';
import type { FileIdentity, hashFileHandle } from './asset-ingest.js';
import { sameFileIdentity, toFileIdentity } from './media-probe.js';
import type { openProxyFileForRead } from './media-protocol.js';
import {
  classifyProxyFsError,
  type ProxyHashCheckResult,
  type SourceIdentityVerificationResult,
  type ensureVideoProxy,
  type readReadyVideoProxy,
} from './proxy-manager.js';

/** 代理因暂时性系统错误（EMFILE/EIO/EACCES 等）置为 failed 后，安排一次延迟自动重新校验的等待时长（毫秒）。 */
export const PROXY_TRANSIENT_RETRY_MS = 15_000;

/** 原件流式读取已核验通过的指纹与物理身份缓存条目。 */
export interface VerifiedAssetIdentity extends FileIdentity {
  readonly sha256: string;
}

/** 代理视频已通过内容 SHA-256 核验的物理身份缓存条目。 */
export interface VerifiedProxyIdentity extends FileIdentity {
  readonly sourceSha256: string;
  readonly proxySha256: string;
}

/** 校验已就绪代理条目后的分类结果。 */
export type ReadyProxyResolution =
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

export interface VideoProxyEntry {
  state: VideoProxyState;
  proxyPath?: string;
  indexPath?: string;
  index?: VideoProxyIndex;
  proxyIdentity?: FileIdentity;
  indexIdentity?: FileIdentity;
}

/** 单个打开作品的媒体访问依赖；测试可注入代理生成、哈希与只读打开替身。 */
export interface WorkMediaSessionDeps {
  ensureVideoProxy?: typeof ensureVideoProxy;
  readReadyVideoProxy?: typeof readReadyVideoProxy;
  hashFileHandle?: typeof hashFileHandle;
  hashProxyFileHandle?: typeof hashFileHandle;
  openProxyFileForRead?: typeof openProxyFileForRead;
}

/** `WorkMediaSession` 构造参数对象。 */
export interface WorkMediaSessionOptions {
  readonly editor: WorkEditorReadPort;
  /** 作品关闭或切换时中止，共享哈希与代理生成随之停止。 */
  readonly signal: AbortSignal;
  /** 宿主未关闭且本会话仍属于当前打开作品。 */
  readonly isActive: () => boolean;
  readonly broadcast: () => void;
  /** 任务真正开始执行时读取，排队期间的路径修改对未开始任务生效。 */
  readonly ffmpegPath: () => string | undefined;
  readonly deps?: WorkMediaSessionDeps | undefined;
}

/** `WorkMediaSession` 跨子模块共享的内部会话状态容器。 */
export interface MediaSessionState {
  readonly editor: WorkEditorReadPort;
  readonly signal: AbortSignal;
  readonly isActive: () => boolean;
  readonly broadcast: () => void;
  readonly ffmpegPath: () => string | undefined;
  readonly deps: WorkMediaSessionDeps;
  /** 标记编辑器当前可能处于试看态；仅进入 review_card(preview) 时置 true，观测到 base 态即归 false。 */
  mayHavePreview: boolean;
  proxyQueue: Promise<void>;
  readonly videoProxies: Map<string, VideoProxyEntry>;
  readonly verifiedAssets: Map<string, VerifiedAssetIdentity>;
  readonly rejectedAssets: Map<string, VerifiedAssetIdentity>;
  readonly inFlightAssetHashes: Map<string, Promise<SourceIdentityVerificationResult>>;
  readonly verifiedProxies: Map<string, VerifiedProxyIdentity>;
  readonly inFlightProxyHashes: Map<string, Promise<ProxyHashCheckResult>>;
  readonly inFlightProxyDecodeReports: Set<string>;
  readonly proxyTransientRetryTimers: Map<string, ReturnType<typeof setTimeout>>;
  readonly proxyAutoRetries: Set<string>;
  reconcilingProxies: boolean;
  lastReconciled?: { work: WorkDocument; previewCardId: string | undefined };
}

export function createMediaSessionState(options: WorkMediaSessionOptions): MediaSessionState {
  return {
    editor: options.editor,
    signal: options.signal,
    isActive: options.isActive,
    broadcast: options.broadcast,
    ffmpegPath: options.ffmpegPath,
    deps: options.deps ?? {},
    mayHavePreview: false,
    proxyQueue: Promise.resolve(),
    videoProxies: new Map(),
    verifiedAssets: new Map(),
    rejectedAssets: new Map(),
    inFlightAssetHashes: new Map(),
    verifiedProxies: new Map(),
    inFlightProxyHashes: new Map(),
    inFlightProxyDecodeReports: new Set(),
    proxyTransientRetryTimers: new Map(),
    proxyAutoRetries: new Set(),
    reconcilingProxies: false,
  };
}

export function fileIdentityKey(identity: FileIdentity): string {
  return `${identity.dev}:${identity.ino}:${identity.size}:${identity.mtimeNs}:${identity.ctimeNs}`;
}

/**
 * 读取代理视频或索引文件的 lstat 物理身份五元组（含 ctimeNs），并区分缺失/非法文件与暂时性/权限类错误。
 */
export function inspectProxyFileIdentity(
  filePath: string,
):
  | { status: 'ok'; identity: FileIdentity }
  | { status: 'corrupt' }
  | { status: 'transient'; reason: string } {
  try {
    const stat = lstatSync(filePath, { bigint: true, throwIfNoEntry: false });
    if (!stat?.isFile() || stat.nlink !== 1n) return { status: 'corrupt' };
    return { status: 'ok', identity: toFileIdentity(stat) };
  } catch (error) {
    const classified = classifyProxyFsError(error);
    if (classified.kind === 'transient' || classified.kind === 'changed') {
      return { status: 'transient', reason: classified.reason };
    }
    return { status: 'corrupt' };
  }
}

/** 剥离可能包含本机路径的代理错误文本，确保快照与界面不泄露磁盘路径。 */
export function sanitizeProxyReason(raw: unknown, fallback = '视频代理生成失败'): string {
  const text = (raw instanceof Error ? raw.message : typeof raw === 'string' ? raw : '').trim();
  if (!text || /[/\\]/.test(text) || /[A-Za-z]:/.test(text)) return fallback;
  return text;
}

export function findActiveSessionAsset(
  state: MediaSessionState,
  id: string,
): AssetRecord | undefined {
  const registered = state.editor.repo.work.assets.find((item) => item.id === id);
  if (registered) return registered;
  if (!state.mayHavePreview) return undefined;
  const view = state.editor.view();
  if (view.status === 'preview') {
    return view.work.assets.find((item) => item.id === id);
  }
  state.mayHavePreview = false;
  return undefined;
}

/** 收集当前正式作品与试看投影中的全部视频素材（按素材 ID 去重，试看投影优先覆盖同 ID）。仅在可能处于试看态时调用 editor.view()。 */
export function collectActiveSessionVideos(state: MediaSessionState): {
  videos: Map<string, AssetRecord>;
  previewCardId: string | undefined;
} {
  const videos = new Map<string, AssetRecord>();
  for (const asset of state.editor.repo.work.assets) {
    if (asset.kind === 'video') videos.set(asset.id, asset);
  }
  if (!state.mayHavePreview) return { videos, previewCardId: undefined };
  try {
    const view = state.editor.view();
    if (view.status !== 'preview') {
      state.mayHavePreview = false;
      return { videos, previewCardId: undefined };
    }
    for (const asset of view.work.assets) {
      if (asset.kind === 'video') videos.set(asset.id, asset);
    }
    return { videos, previewCardId: view.cardId ?? view.planId };
  } catch {
    // 试看投影暂时无效时回退正式作品清单，避免阻塞广播与状态同步。
    return { videos, previewCardId: undefined };
  }
}

export function isProxyEntryIdentityUnchanged(
  entry: VideoProxyEntry,
  proxyIdentity: FileIdentity | undefined,
  indexIdentity: FileIdentity | undefined,
): boolean {
  return Boolean(
    entry.indexPath &&
    entry.proxyIdentity &&
    entry.indexIdentity &&
    entry.index &&
    proxyIdentity &&
    indexIdentity &&
    sameFileIdentity(proxyIdentity, entry.proxyIdentity) &&
    sameFileIdentity(indexIdentity, entry.indexIdentity) &&
    Number(proxyIdentity.size) === entry.index.proxySizeBytes,
  );
}

export function refreshVerifiedProxyEntry(
  state: MediaSessionState,
  asset: AssetRecord,
  entry: VideoProxyEntry,
  verified: Extract<ReadyProxyResolution, { status: 'ok' }>,
): void {
  // 仅在内容指纹校验通过且仍为同一代就绪条目时刷新内存条目与物理身份，防止旧代或损坏代理覆盖原身份。
  if (state.videoProxies.get(asset.id) !== entry) return;
  entry.indexPath = verified.indexPath;
  entry.index = verified.index;
  entry.proxyIdentity = verified.proxyIdentity;
  entry.indexIdentity = verified.indexIdentity;
  entry.state = {
    status: 'ready',
    sourceSha256: asset.sha256,
    sourceWidthPx: verified.index.sourceWidthPx,
    sourceHeightPx: verified.index.sourceHeightPx,
    frameCount: verified.index.sourceFrameTicks.length,
  };
}

export interface ProxyDiskCandidate {
  readonly proxyPath: string;
  readonly indexPath: string | undefined;
  readonly index: VideoProxyIndex;
  readonly proxyIdentity: FileIdentity | undefined;
  readonly indexIdentity: FileIdentity | undefined;
}

export type ReloadProxyResult =
  | { status: 'ok'; candidate: ProxyDiskCandidate }
  | { status: 'retry' }
  | { status: 'corrupt'; reason: string }
  | { status: 'transient'; reason: string };

export interface ResolveReadyProxyOptions {
  readonly forceHashCheck?: boolean | undefined;
  readonly requestSignal?: AbortSignal | undefined;
  readonly allowFailedEntry?: boolean | undefined;
}
