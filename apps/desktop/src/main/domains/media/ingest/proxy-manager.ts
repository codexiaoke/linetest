import { constants, lstatSync, readFileSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import {
  AssetRecordSchema,
  VideoProxyIndexSchema,
  type AssetRecord,
  type VideoProxyIndex,
} from '@linetest/contracts';
import { workPath } from '../../../infra/acp-policy.js';
import { hashFileHandle, sameFileIdentity, type FileIdentity } from './asset-ingest.js';
import { toFileIdentity } from './media-probe.js';
import {
  coversVideo,
  encodeAndPublishProxy,
  parseShowinfoDisplaySize,
  resolveProxyToolchain,
} from './proxy-encoder.js';

export { parseShowinfoDisplaySize };

const CACHE_DIR = '.linetest/proxies';

/** 数组下标是代理帧号，值是原件显示时间的整数刻度。代理文件以首个视频帧的刻度为零点，并固化原件尺寸。 */
export type ProxyIndex = VideoProxyIndex;

/** 就绪时同时取得代理视频与帧映射；不可用或失败时带可读原因。 */
export type VideoProxyResult =
  | { status: 'ready'; proxyPath: string; indexPath: string; index: ProxyIndex; reused: boolean }
  | { status: 'unavailable' | 'failed'; reason: string };

const pendingByPath = new Map<string, Promise<VideoProxyResult>>();
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** 明确判定为代理文件缺失、非普通文件或符号链接异常的系统错误码（允许删除代理缓存并自愈）。 */
const CORRUPT_PROXY_FS_CODES = new Set(['ENOENT', 'ENOTDIR', 'ELOOP', 'EISDIR']);

function readErrorCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

/** 根据底层文件系统错误码生成不泄露磁盘路径的可读中文原因。 */
export function formatProxyFsErrorReason(code: string | undefined): string {
  switch (code) {
    case 'EACCES':
    case 'EPERM':
      return '视频代理文件无读取权限';
    case 'EMFILE':
    case 'ENFILE':
      return '系统打开文件数达到上限，暂时无法读取视频代理';
    case 'EIO':
      return '读取视频代理时发生磁盘 I/O 错误';
    case 'EBUSY':
    case 'EAGAIN':
    case 'EWOULDBLOCK':
      return '视频代理文件暂时繁忙，无法读取';
    default:
      return '读取视频代理时发生暂时性系统错误';
  }
}

/**
 * 区分代理文件操作异常属于「明确损坏/缺失」「读取期间文件身份变化」还是「暂时性/权限类错误」：
 * 仅 ENOENT/ENOTDIR/ELOOP/EISDIR、索引 JSON 损坏或结构校验失败归类为 corrupt（允许删除重建）；
 * 读取期间文件身份变化归类为 changed（允许重查一次，连续变化按暂时性错误处理且不删文件）；
 * EMFILE/EACCES/EIO 等系统错误归类为 transient，严禁删除磁盘上的代理缓存文件。
 */
export function classifyProxyFsError(
  error: unknown,
):
  | { kind: 'corrupt'; reason: string }
  | { kind: 'changed'; reason: string }
  | { kind: 'transient'; code: string | undefined; reason: string } {
  if (error instanceof SyntaxError) return { kind: 'corrupt', reason: '视频代理索引已损坏' };
  const code = readErrorCode(error);
  if (code && CORRUPT_PROXY_FS_CODES.has(code)) {
    return { kind: 'corrupt', reason: '视频代理缓存缺失或已损坏' };
  }
  if (code) return { kind: 'transient', code, reason: formatProxyFsErrorReason(code) };
  const text = error instanceof Error ? error.message : '';
  if (text.includes('读取期间代理文件身份已变化')) {
    return { kind: 'changed', reason: '读取期间代理文件身份已变化' };
  }
  const corruptMessage =
    text.includes('代理文件不存在') ||
    text.includes('代理缓存必须是独立普通文件') ||
    text.includes('代理文件大小与索引不一致');
  if (corruptMessage) return { kind: 'corrupt', reason: '视频代理缓存缺失或已损坏' };
  return { kind: 'transient', code: undefined, reason: formatProxyFsErrorReason(undefined) };
}

/** 代理视频内容 SHA-256 校验结果：区分校验通过、校验期间身份变化、明确损坏与暂时性/权限类错误。 */
export type ProxyHashCheckResult =
  | { status: 'ok'; identity: FileIdentity }
  | { status: 'changed'; reason: string }
  | { status: 'corrupt'; reason: string }
  | { status: 'transient'; code: string | undefined; reason: string };

async function verifyOpenProxyHandle(input: {
  handle: FileHandle;
  expected: FileIdentity;
  expectedSha256: string;
  expectedSizeBytes: number;
  runHash: typeof hashFileHandle;
  signal?: AbortSignal | undefined;
}): Promise<ProxyHashCheckResult> {
  const { handle, expected, expectedSha256, expectedSizeBytes, runHash, signal } = input;
  const statBefore = await handle.stat({ bigint: true });
  if (!statBefore.isFile() || statBefore.nlink !== 1n) {
    return { status: 'corrupt', reason: '视频代理缓存缺失或已损坏' };
  }
  if (statBefore.dev !== expected.dev || statBefore.ino !== expected.ino) {
    return { status: 'changed', reason: '视频代理文件在校验期间发生变化' };
  }
  if (Number(statBefore.size) !== expectedSizeBytes) {
    return { status: 'corrupt', reason: '视频代理缓存缺失或已损坏' };
  }
  const identityBefore = toFileIdentity(statBefore);
  const digest = await runHash(handle, signal);
  const identityAfter = toFileIdentity(await handle.stat({ bigint: true }));
  if (!sameFileIdentity(identityBefore, identityAfter)) {
    return { status: 'changed', reason: '视频代理文件在校验期间发生变化' };
  }
  if (digest !== expectedSha256) return { status: 'corrupt', reason: '视频代理内容指纹不符' };
  return { status: 'ok', identity: identityBefore };
}

/**
 * 以无跟随只读句柄流式计算代理视频 SHA-256 并与索引登记的指纹及字节数比对。
 * 读取前后核验物理身份五元组（dev/ino/size/mtimeNs/ctimeNs），防止并发改写穿透；
 * 仅文件缺失、非独立普通文件或大小/指纹不符返回 corrupt；校验期间文件身份变化返回 changed（不直接删文件）；
 * EMFILE/EACCES/EIO 等返回 transient 且不删文件。
 */
export async function verifyVideoProxyFileHash(
  proxyPath: string,
  expectedSha256: string,
  expectedSizeBytes: number,
  options?: { signal?: AbortSignal | undefined; hashHandle?: typeof hashFileHandle | undefined },
): Promise<ProxyHashCheckResult> {
  const signal = options?.signal;
  signal?.throwIfAborted();
  const runHash = options?.hashHandle ?? hashFileHandle;
  try {
    const expected = lstatSync(proxyPath, { bigint: true, throwIfNoEntry: false });
    if (!expected?.isFile() || expected.nlink !== 1n) {
      return { status: 'corrupt', reason: '视频代理缓存缺失或已损坏' };
    }
    const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);
    const handle = await open(proxyPath, flags);
    try {
      return await verifyOpenProxyHandle({
        handle,
        expected: toFileIdentity(expected),
        expectedSha256,
        expectedSizeBytes,
        runHash,
        signal,
      });
    } finally {
      await handle.close().catch(() => {});
    }
  } catch (error) {
    if (signal?.aborted) throw error;
    const classified = classifyProxyFsError(error);
    if (classified.kind === 'transient') {
      return { status: 'transient', code: classified.code, reason: classified.reason };
    }
    return { status: classified.kind, reason: classified.reason };
  }
}

function isStandaloneRegularFile(path: string): { size: number } | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return stat?.isFile() && stat.nlink === 1 ? { size: stat.size } : undefined;
}

function readCachedIndex(
  indexPath: string,
  proxyPath: string,
  allowLegacyWithoutHash = false,
): ProxyIndex | undefined {
  const proxy = isStandaloneRegularFile(proxyPath);
  if (!proxy || !isStandaloneRegularFile(indexPath)) return undefined;
  try {
    const parsed = VideoProxyIndexSchema.safeParse(JSON.parse(readFileSync(indexPath, 'utf8')));
    // 默认仅放行带 proxySha256 的完整 v2 索引；allowLegacyWithoutHash=true 时一并返回缺 proxySha256 的旧版 v2 索引以区分升级与损坏。
    if (!parsed.success || parsed.data.proxySizeBytes !== proxy.size) return undefined;
    if (!allowLegacyWithoutHash && parsed.data.proxySha256 === undefined) return undefined;
    return parsed.data;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    const code = readErrorCode(error);
    if (code && CORRUPT_PROXY_FS_CODES.has(code)) return undefined;
    throw error;
  }
}

/**
 * 校验并返回当前作品 `.linetest/proxies/` 下已就绪的 v2 代理路径与索引；旧版或越界均返回 undefined。
 * 传入 `{ allowLegacyWithoutHash: true }` 时一并返回缺 `proxySha256` 的旧版 v2 索引（`index.proxySha256 === undefined`），
 * 供上层将其与缺失/损坏索引区分开，走升级路径而不消耗损坏重试额度。
 */
export function readReadyVideoProxy(
  directory: string,
  record: AssetRecord,
  options?: { allowLegacyWithoutHash?: boolean },
): { proxyPath: string; indexPath: string; index: ProxyIndex } | undefined {
  const asset = AssetRecordSchema.parse(record);
  if (asset.kind !== 'video') return undefined;
  const stem = `${CACHE_DIR}/${asset.sha256.slice(0, 16)}`;
  const proxyPath = workPath(directory, `${stem}.720p.mp4`);
  const indexPath = workPath(directory, `${stem}.index.json`);
  const cached = readCachedIndex(indexPath, proxyPath, options?.allowLegacyWithoutHash ?? false);
  if (!cached || cached.sourceSha256 !== asset.sha256 || !coversVideo(cached, asset.durationTicks))
    return undefined;
  return { proxyPath, indexPath, index: cached };
}

/** 代理生成前向宿主委托源文件指纹核验的结果，便于与协议侧复用已核验缓存及在途哈希表。 */
export type SourceIdentityVerificationResult = 'verified' | 'mismatch' | 'changed';

/** `ensureVideoProxy` 可选运行配置。 */
export interface EnsureVideoProxyOptions {
  readonly ffmpegPath?: string | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly onSourceVerified?: ((identity: FileIdentity) => void) | undefined;
  readonly verifySourceIdentity?:
    | ((identity: FileIdentity, signal?: AbortSignal) => Promise<SourceIdentityVerificationResult>)
    | undefined;
}

function assertProxySourceStat(
  archived: boolean,
  expected: { dev: bigint; ino: bigint } | undefined,
  stat: { isFile: () => boolean; nlink: bigint; dev: bigint; ino: bigint },
): void {
  const archivedMismatch =
    archived && (stat.nlink !== 1n || stat.dev !== expected?.dev || stat.ino !== expected?.ino);
  if (!stat.isFile() || archivedMismatch) {
    throw new Error('视频素材必须是普通文件，归档素材须是独立文件');
  }
}

async function verifySourceDirectly(
  sourceHandle: FileHandle,
  sourceBefore: FileIdentity,
  expectedSha256: string,
  signal?: AbortSignal,
): Promise<void> {
  const digest = await hashFileHandle(sourceHandle, signal);
  if (digest !== expectedSha256) throw new Error('视频素材内容与登记指纹不符');
  const identityAfter = toFileIdentity(await sourceHandle.stat({ bigint: true }));
  if (!sameFileIdentity(sourceBefore, identityAfter)) {
    throw new Error('视频素材在生成代理期间发生变化');
  }
}

async function openAndVerifyProxySource(input: {
  directory: string;
  asset: AssetRecord;
  source: string;
  options: EnsureVideoProxyOptions;
}): Promise<FileIdentity> {
  const { directory, asset, source, options } = input;
  const { signal, onSourceVerified, verifySourceIdentity } = options;
  const archived = asset.location.kind === 'archived';
  if (archived) workPath(directory, asset.location.path);
  const expectedBefore = archived
    ? lstatSync(source, { bigint: true, throwIfNoEntry: false })
    : undefined;
  if (archived && (!expectedBefore?.isFile() || expectedBefore.nlink !== 1n)) {
    throw new Error('视频素材必须是普通文件，归档素材须是独立文件');
  }
  const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);
  const sourceHandle = await open(source, archived ? flags | (constants.O_NOFOLLOW ?? 0) : flags);
  let closed = false;
  const closeSource = async () => {
    if (closed) return;
    closed = true;
    await sourceHandle.close().catch(() => {});
  };
  try {
    const statBefore = await sourceHandle.stat({ bigint: true });
    assertProxySourceStat(archived, expectedBefore, statBefore);
    const sourceBefore = toFileIdentity(statBefore);
    if (verifySourceIdentity) {
      // 委托宿主共享在途表/已核验缓存完成核验前先释放临时探测句柄，避免多占文件描述符。
      await closeSource();
      const verification = await verifySourceIdentity(sourceBefore, signal);
      if (verification === 'mismatch') throw new Error('视频素材内容与登记指纹不符');
      if (verification === 'changed') throw new Error('视频素材在生成代理期间发生变化');
    } else {
      await verifySourceDirectly(sourceHandle, sourceBefore, asset.sha256, signal);
    }
    onSourceVerified?.(sourceBefore);
    return sourceBefore;
  } finally {
    await closeSource();
  }
}

async function buildVideoProxy(input: {
  directory: string;
  asset: AssetRecord;
  source: string;
  stem: string;
  proxyPath: string;
  indexPath: string;
  options: EnsureVideoProxyOptions;
}): Promise<VideoProxyResult> {
  const { directory, asset, source, stem, proxyPath, indexPath, options } = input;
  const { signal } = options;
  signal?.throwIfAborted();
  workPath(directory, `${stem}.720p.mp4`);
  workPath(directory, `${stem}.index.json`);
  let cached: ProxyIndex | undefined;
  try {
    cached = readCachedIndex(indexPath, proxyPath);
  } catch (error) {
    const classified = classifyProxyFsError(error);
    if (classified.kind === 'transient' || classified.kind === 'changed') {
      return { status: 'failed', reason: classified.reason };
    }
    throw error;
  }
  if (cached) {
    if (cached.sourceSha256 !== asset.sha256) throw new Error('视频代理缓存的短指纹冲突');
    if (coversVideo(cached, asset.durationTicks)) {
      return { status: 'ready', proxyPath, indexPath, index: cached, reused: true };
    }
  }
  const toolchain = await resolveProxyToolchain(options.ffmpegPath, signal);
  if (!toolchain.ok) return { status: 'unavailable', reason: toolchain.reason };
  const sourceBefore = await openAndVerifyProxySource({ directory, asset, source, options });
  signal?.throwIfAborted();
  return encodeAndPublishProxy({
    directory,
    cacheDir: CACHE_DIR,
    asset,
    source,
    stem,
    proxyPath,
    indexPath,
    ffmpeg: toolchain.ffmpeg,
    encoder: toolchain.encoder,
    sourceBefore,
    signal,
  });
}

/**
 * 为已登记视频生成 720p 短 GOP 代理。同一作品和文件名前缀的请求串行，允许独立取消或重试。
 * 若本次执行对原件完成了流式 SHA-256 核验，可通过可选回调回传原件物理身份五元组供上层缓存复用；
 * 调用方也可传入 verifySourceIdentity 与媒体协议共享在途去重表及已核验缓存，避免同一文件并发重复读取。
 */
export async function ensureVideoProxy(
  directory: string,
  record: AssetRecord,
  options: EnsureVideoProxyOptions = {},
): Promise<VideoProxyResult> {
  try {
    options.signal?.throwIfAborted();
    const asset = AssetRecordSchema.parse(record);
    if (asset.kind !== 'video') throw new Error('预览代理仅适用于视频素材');
    const source =
      asset.location.kind === 'archived'
        ? workPath(directory, asset.location.path)
        : asset.location.path;
    if (!isAbsolute(source)) throw new Error('视频素材必须使用本机绝对路径');
    const stem = `${CACHE_DIR}/${asset.sha256.slice(0, 16)}`;
    const proxyPath = workPath(directory, `${stem}.720p.mp4`);
    const indexPath = workPath(directory, `${stem}.index.json`);
    const previous = pendingByPath.get(proxyPath);
    const result = (async () => {
      await previous;
      try {
        return await buildVideoProxy({
          directory,
          asset,
          source,
          stem,
          proxyPath,
          indexPath,
          options,
        });
      } catch (error) {
        return { status: 'failed', reason: message(error) } as const;
      }
    })();
    pendingByPath.set(proxyPath, result);
    try {
      return await result;
    } finally {
      if (pendingByPath.get(proxyPath) === result) pendingByPath.delete(proxyPath);
    }
  } catch (error) {
    return { status: 'failed', reason: message(error) };
  }
}
