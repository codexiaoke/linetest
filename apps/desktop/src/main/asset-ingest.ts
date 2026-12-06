import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, realpathSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, extname, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import {
  ClipSchema,
  TICKS_PER_SECOND,
  WorkAssetPathSchema,
  type AssetRecord,
  type DesktopRequest,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { workPath } from './acp-policy.js';
import { verifyFfmpegLicenseBanner } from './ffmpeg-license.js';
import { wavFileDuration } from './wav.js';

const run = promisify(execFile);
const mediaTypes = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
} as const;

/** 导入框、素材登记和只读窄桥共用一组允许的本地媒体格式。 */
export const MEDIA_EXTENSIONS = Object.keys(mediaTypes);
/** 由媒体扩展名解析容器类型；历史作品可含尚未接通的其他格式。 */
export function mediaMime(path: string) {
  const ext = extname(path).slice(1).toLowerCase();
  if (Object.hasOwn(mediaTypes, ext)) return mediaTypes[ext as keyof typeof mediaTypes];
}

function requireMediaMime(path: string) {
  const mime = mediaMime(path);
  if (!mime) throw new Error('不支持此素材格式：' + extname(path));
  return mime;
}

/** 主进程根据清单定位文件；归档项不能通过链接越过作品目录。 */
function registeredMediaPath(directory: string, asset: AssetRecord) {
  const file =
    asset.location.kind === 'archived'
      ? workPath(directory, asset.location.path)
      : asset.location.path;
  if (!statSync(file, { throwIfNoEntry: false })?.isFile())
    throw new Error('素材文件不存在或不是普通文件');
  return file;
}

/** 只从已解析的登记项读取原件，复核指纹，防止文件被替换后传出无关内容。 */
export async function readAssetBytes(directory: string, asset: AssetRecord, signal?: AbortSignal) {
  const file = registeredMediaPath(directory, asset);
  const mimeType = requireMediaMime(file);
  const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    if (!(await handle.stat()).isFile()) throw new Error('素材必须是普通文件');
    const bytes = await handle.readFile({ signal });
    if (createHash('sha256').update(bytes).digest('hex') !== asset.sha256)
      throw new Error('素材内容与登记指纹不符：' + asset.id);
    return { mimeType, bytes };
  } finally {
    await handle.close();
  }
}

async function probeDuration(path: string) {
  if (extname(path).toLowerCase() === '.wav') {
    try {
      return wavFileDuration(path);
    } catch {
      /* 压缩 WAV 继续交给合规的探测器。 */
    }
  }
  try {
    const options = { timeout: 5000, killSignal: 'SIGKILL' } as const;
    const version = await run('ffprobe', ['-version'], options);
    verifyFfmpegLicenseBanner(version.stdout + '\n' + version.stderr, 'ffprobe');
    const { stdout } = await run(
      'ffprobe',
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-show_entries',
        'format=duration',
        '-of',
        'default=nw=1:nk=1',
        path,
      ],
      options,
    );
    const ticks = Math.round(Number(stdout.trim()) * TICKS_PER_SECOND);
    if (Number.isSafeInteger(ticks) && ticks > 0) return ticks;
  } catch {
    /* 本机没有合规探测器或容器不支持时仍可登记。 */
  }
  return undefined;
}

async function fileDigest(path: string) {
  const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    if (!(await file.stat()).isFile()) throw new Error('只能导入普通文件');
    const hash = createHash('sha256');
    for await (const bytes of file.createReadStream({ autoClose: false })) hash.update(bytes);
    return hash.digest('hex');
  } finally {
    await file.close();
  }
}

async function hasOriginal(directory: string, asset: AssetRecord, selected: string) {
  try {
    const path = registeredMediaPath(directory, asset);
    return path === selected || (await fileDigest(path)) === asset.sha256;
  } catch {
    return false;
  }
}

/** 内容指纹流式计算；可选落轨与首次登记作为同一组创作者命令提交。 */
export async function ingestAsset(
  directory: string,
  work: WorkDocument,
  filePath: string,
  request: Extract<DesktopRequest, { type: 'import_asset' }>,
): Promise<WorkCommand[]> {
  const file = realpathSync.native(filePath);
  const mime = requireMediaMime(file);
  const sha256 = await fileDigest(file);
  const existing = work.assets.find((asset) => asset.sha256 === sha256);
  const mediaKind = mime.split('/')[0];
  if (mediaKind !== 'image' && mediaKind !== 'audio' && mediaKind !== 'video')
    throw new Error('不支持此媒体类型');
  const durationTicks =
    existing?.durationTicks ?? (mediaKind === 'image' ? undefined : await probeDuration(file));
  const commands: WorkCommand[] = [];
  let asset = existing;
  // 正常重复导入保持原登记。若原件已丢失或换成其他内容，用户选中的同指纹文件可恢复所有旧引用。
  if (!asset || !(await hasOriginal(directory, asset, file))) {
    const rel = relative(directory, file).split(sep).join('/');
    asset = {
      ...existing,
      id: existing?.id ?? randomUUID(),
      kind: mediaKind,
      sha256,
      licenseStatus: existing?.licenseStatus ?? 'unconfirmed',
      location: rel.startsWith('assets/')
        ? { kind: 'archived', path: WorkAssetPathSchema.parse(rel) }
        : { kind: 'external', path: file },
      ...(durationTicks !== undefined && { durationTicks }),
    };
    commands.push({ type: existing ? 'update_asset' : 'register_asset', asset });
  }
  if (request.insertAtTick === undefined) return commands;
  const trackKind = { image: 'overlay', audio: 'audio', video: 'main' }[mediaKind];
  const track = work.tracks.find((t) =>
    request.trackId ? t.id === request.trackId : t.kind === trackKind,
  );
  if (!track) throw new Error('找不到目标轨道');
  const title = basename(file);
  const takeId = randomUUID();
  const clip = ClipSchema.parse({
    id: randomUUID(),
    title,
    activeTakeId: takeId,
    range: {
      startTick: request.insertAtTick,
      endTick: request.insertAtTick + (durationTicks ?? 4 * TICKS_PER_SECOND),
    },
    takes: [
      {
        id: takeId,
        label: title,
        payload: {
          kind: 'media',
          assetId: asset.id,
          stream: asset.kind === 'audio' ? 'audio' : 'visual',
        },
      },
    ],
    ...(asset.kind === 'image' && {
      transform: {
        x: 0.1,
        y: 0.1,
        width: 0.8,
        height: 0.8,
        rotationDegrees: 0,
        opacity: 1,
        blendMode: 'normal',
        fit: 'contain',
      },
    }),
  });
  commands.push({ type: 'add_clip', trackId: track.id, clip });
  return commands;
}
