import { createHash, randomUUID } from 'node:crypto';
import {
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, extname, relative, sep } from 'node:path';
import {
  createMediaClip,
  mediaTrackKind,
  privateAudioSource,
  WorkAssetPathSchema,
  type AssetRecord,
  type DesktopRequest,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import type { PluginMedia } from '@linetest/plugin-sdk';
import { workPath } from '../../../infra/acp-policy.js';
import { createFileAtomic } from '../../../infra/atomic-fs.js';
import {
  MEDIA_EXTENSIONS,
  fileDigest,
  fileDigestWithIdentity,
  hashFileHandle,
  mediaMime,
  probeMedia,
  requireMediaMime,
  sameFileIdentity,
  toFileIdentity,
  type FileIdentity,
} from './media-probe.js';

export {
  MEDIA_EXTENSIONS,
  fileDigest,
  hashFileHandle,
  mediaMime,
  probeMedia,
  sameFileIdentity,
  toFileIdentity,
  type FileIdentity,
};

/** 主进程根据清单定位文件；归档项不能通过链接越过作品目录。 */
export function registeredMediaPath(directory: string, asset: AssetRecord) {
  const file =
    asset.location.kind === 'archived'
      ? workPath(directory, asset.location.path)
      : asset.location.path;
  if (!statSync(file, { throwIfNoEntry: false })?.isFile())
    throw new Error('素材文件不存在或不是普通文件');
  return file;
}

function assertArchivedFileIdentity(
  expected: { dev: bigint; ino: bigint } | undefined,
  stat: { isFile: () => boolean; nlink: bigint; dev: bigint; ino: bigint },
): void {
  if (!stat.isFile()) throw new Error('素材必须是普通文件');
  // 在同一描述符上确认归档文件身份和链接数，再读取或交给上层流式消费。
  if (expected && (stat.nlink !== 1n || stat.dev !== expected.dev || stat.ino !== expected.ino)) {
    throw new Error('读取期间归档素材已变化');
  }
}

async function openVerifiedAssetHandle(directory: string, asset: AssetRecord) {
  const archived = asset.location.kind === 'archived';
  const file = archived
    ? workPath(directory, asset.location.path)
    : registeredMediaPath(directory, asset);
  const expected = archived ? lstatSync(file, { bigint: true, throwIfNoEntry: false }) : undefined;
  if (archived && !expected) throw new Error('素材文件不存在');
  if (expected && (!expected.isFile() || expected.nlink !== 1n))
    throw new Error('归档素材必须是独立普通文件');
  const mimeType = requireMediaMime(file);
  const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);
  const handle = await open(file, archived ? flags | (constants.O_NOFOLLOW ?? 0) : flags);
  try {
    const stat = await handle.stat({ bigint: true });
    assertArchivedFileIdentity(expected, stat);
    return { handle, mimeType, stat };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

/** 只从已解析的登记项读取原件，复核指纹，防止文件被替换后传出无关内容。 */
export async function readAssetBytes(directory: string, asset: AssetRecord, signal?: AbortSignal) {
  const { handle, mimeType } = await openVerifiedAssetHandle(directory, asset);
  try {
    const bytes = await handle.readFile({ signal });
    if (createHash('sha256').update(bytes).digest('hex') !== asset.sha256)
      throw new Error('素材内容与登记指纹不符：' + asset.id);
    return { mimeType, bytes };
  } finally {
    await handle.close();
  }
}

async function hasOriginal(
  directory: string,
  asset: AssetRecord,
  selected: string,
  signal?: AbortSignal,
) {
  try {
    const path = registeredMediaPath(directory, asset);
    return path === selected || (await fileDigest(path, signal)) === asset.sha256;
  } catch {
    signal?.throwIfAborted();
    return false;
  }
}

function resolveExtensionKind(mime: string): AssetRecord['kind'] {
  const topKind = mime.split('/')[0];
  if (topKind === 'image' || topKind === 'audio' || topKind === 'video') return topKind;
  if (topKind === 'model') return 'model_3d';
  throw new Error('不支持此媒体类型');
}

function buildUpdatedAssetRecord(input: {
  directory: string;
  file: string;
  sha256: string;
  mediaKind: AssetRecord['kind'];
  durationTicks: number | undefined;
  existing: AssetRecord | undefined;
}): AssetRecord {
  const { directory, file, sha256, mediaKind, durationTicks, existing } = input;
  // 导入文件与作品目录两侧均须先经 realpathSync.native 规范化再求相对路径；
  // 若作品目录路径经过符号链接（如 macOS 下 /var -> /private/var）而未规范化，
  // relative 会得到跨根的 ../ 路径，导致作品内 assets/ 下的素材被误判为外部素材。
  const workRoot = realpathSync.native(directory);
  const rel = relative(workRoot, file).split(sep).join('/');
  const audioSource = existing && privateAudioSource(existing);
  return {
    ...existing,
    ...(audioSource && { audioSource }),
    id: existing?.id ?? randomUUID(),
    kind: mediaKind,
    sha256,
    // 创作者直接提供的本地素材默认自有，重新关联不得覆盖已有的授权判断。
    licenseStatus: existing?.licenseStatus ?? 'owned',
    location: rel.startsWith('assets/')
      ? { kind: 'archived', path: WorkAssetPathSchema.parse(rel) }
      : { kind: 'external', path: file },
    ...(durationTicks !== undefined && { durationTicks }),
  };
}

function pointsToSameFile(directory: string, asset: AssetRecord, file: string): boolean {
  try {
    return realpathSync.native(registeredMediaPath(directory, asset)) === file;
  } catch {
    return false;
  }
}

function appendInsertClipCommand(input: {
  work: WorkDocument;
  asset: AssetRecord;
  mediaKind: AssetRecord['kind'];
  durationTicks: number | undefined;
  file: string;
  request: Extract<DesktopRequest, { type: 'import_asset' }>;
  commands: WorkCommand[];
}): void {
  const { work, asset, mediaKind, durationTicks, file, request, commands } = input;
  if (request.insertAtTick === undefined) return;
  const trackKind = mediaTrackKind(mediaKind);
  if (!trackKind) return;
  const track = work.tracks.find((t) =>
    request.trackId ? t.id === request.trackId : t.kind === trackKind,
  );
  if (!track) throw new Error('找不到目标轨道');
  const clip = createMediaClip({
    asset: { ...asset, durationTicks },
    title: basename(file),
    startTick: request.insertAtTick,
    id: randomUUID(),
    takeId: randomUUID(),
  });
  commands.push({ type: 'add_clip', trackId: track.id, clip });
}

/** `ingestAsset` 导入请求参数（在原有导入请求基础上支持可选取消信号）。 */
export type IngestAssetRequest = Extract<DesktopRequest, { type: 'import_asset' }> & {
  readonly signal?: AbortSignal | undefined;
};

async function resolveMediaMetadata(
  file: string,
  extensionKind: AssetRecord['kind'],
  existing: AssetRecord | undefined,
  signal?: AbortSignal,
) {
  const needsProbe =
    (extensionKind === 'video' || extensionKind === 'audio') && !existing?.durationTicks;
  const probed = needsProbe ? await probeMedia(file, signal) : undefined;
  // 同指纹重新关联沿用原有登记，改扩展名不能改变旧引用或清除录音来源。
  return {
    mediaKind: existing?.kind ?? probed?.kind ?? extensionKind,
    durationTicks: existing?.durationTicks ?? probed?.durationTicks,
  };
}

/** 内容指纹流式计算；可选落轨与首次登记作为同一组创作者命令提交，并在指纹稳定时附带物理身份供上层预热缓存。 */
export async function ingestAsset(
  directory: string,
  work: WorkDocument,
  filePath: string,
  request: IngestAssetRequest,
) {
  const { signal } = request;
  const file = realpathSync.native(filePath);
  const extensionKind = resolveExtensionKind(requireMediaMime(file));
  const { digest: sha256, identity: fileIdentity } = await fileDigestWithIdentity(file, signal);
  const existing = work.assets.find((asset) => asset.sha256 === sha256);
  const { mediaKind, durationTicks } = await resolveMediaMetadata(
    file,
    extensionKind,
    existing,
    signal,
  );
  const commands: WorkCommand[] = [];
  let asset = existing;
  let pointsToImportedFile: boolean;
  // 正常重复导入保持原登记。若原件已丢失或换成其他内容，用户选中的同指纹文件可恢复所有旧引用。
  if (!asset || !(await hasOriginal(directory, asset, file, signal))) {
    asset = buildUpdatedAssetRecord({
      directory,
      file,
      sha256,
      mediaKind,
      durationTicks,
      existing,
    });
    commands.push({ type: existing ? 'update_asset' : 'register_asset', asset });
    pointsToImportedFile = true;
  } else {
    pointsToImportedFile = pointsToSameFile(directory, asset, file);
  }
  appendInsertClipCommand({ work, asset, mediaKind, durationTicks, file, request, commands });
  const verifiedIdentity = pointsToImportedFile ? fileIdentity : undefined;
  return verifiedIdentity ? { asset, commands, verifiedIdentity } : { asset, commands };
}

/** `ingestGeneratedMedia` 可选配置项。 */
export interface IngestGeneratedMediaOptions {
  readonly origin?:
    Pick<AssetRecord, 'licenseStatus' | 'durationTicks' | 'audioSource'> | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** 插件字节经本地归档入库，不能据此推断创作者拥有版权。仅在首次登记时设定来源。 */
function applyGeneratedOrigin(asset: AssetRecord, origin: IngestGeneratedMediaOptions['origin']) {
  asset.licenseStatus = origin?.licenseStatus ?? 'unconfirmed';
  if (origin?.audioSource) asset.audioSource = origin.audioSource;
  if (origin?.durationTicks !== undefined) asset.durationTicks = origin.durationTicks;
}

/** 插件字节用内容指纹归档，文件名不由插件控制。 */
export async function ingestGeneratedMedia(
  directory: string,
  work: WorkDocument,
  media: PluginMedia,
  options: IngestGeneratedMediaOptions = {},
) {
  const { origin, signal } = options;
  const ext = extname(media.filename).toLowerCase();
  if (!media.bytes.length || requireMediaMime(media.filename).split('/')[0] !== media.kind)
    throw new Error('生成素材为空或类型不受支持');
  const digest = createHash('sha256').update(media.bytes).digest('hex');
  const file = workPath(directory, 'assets/generated/' + digest + ext);
  let created = false;
  const discard = () => {
    if (created) unlinkSync(workPath(directory, 'assets/generated/' + digest + ext));
  };
  try {
    if (existsSync(file)) {
      if ((await fileDigest(file, signal)) !== digest)
        throw new Error('生成素材归档的内容指纹不符');
    } else {
      mkdirSync(dirname(file), { recursive: true });
      createFileAtomic(file, media.bytes);
      created = true;
    }
    const { asset, commands } = await ingestAsset(directory, work, file, {
      type: 'import_asset',
      signal,
    });
    if (asset.kind !== media.kind) throw new Error('生成素材指纹与已登记类型冲突');
    const entry = commands[0];
    if (entry?.type === 'register_asset') applyGeneratedOrigin(entry.asset, origin);
    // 同指纹已有可用登记时复用原件，清除本次创建的重复副本。
    if (!entry) discard();
    return { asset, commands, discard: entry ? discard : undefined };
  } catch (error) {
    discard();
    throw error;
  }
}

/**
 * 以只读句柄方式打开已登记素材，供自定义媒体协议按 Range 流式读取而无需整文件入内存。
 * 归档素材严格沿用 workPath + O_NOFOLLOW + 单硬链 + dev/ino 身份复核；调用方必须在结束或取消时关闭返回的 handle。
 */
export async function openRegisteredAssetForRead(directory: string, asset: AssetRecord) {
  const { handle, mimeType, stat } = await openVerifiedAssetHandle(directory, asset);
  const sizeBytes = Number(stat.size);
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
    await handle.close();
    throw new Error('素材文件大小超出安全范围');
  }
  return { handle, mimeType, sizeBytes, identity: toFileIdentity(stat) };
}
