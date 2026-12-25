import { lstatSync, realpathSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import { ComposerIntakeResultSchema, type ComposerIntakeResult } from '@linetest/contracts';
import { chooseRequestFiles } from '../../agent/session/user-requests.js';
import {
  ingestAsset,
  ingestGeneratedMedia,
  MEDIA_EXTENSIONS,
  mediaMime,
  registeredMediaPath,
} from '../../domains/media/index.js';
import {
  addAuthorizedFolder,
  classifyLocalFile,
  readLocalDocumentFile,
  scanAuthorizedFolder,
} from '../../domains/work/index.js';
import type { HostRequest, OpenWork, WorkbenchHostContext } from '../types.js';
import { invalidateAuthorizedFolders } from '../snapshot-cache.js';
import { assertWorkStillOpen } from '../voice-align.js';

type ImportAssetReq = Extract<HostRequest, { type: 'import_asset' }>;
type RetryAnalysisReq = Extract<HostRequest, { type: 'retry_asset_analysis' }>;
type TranscribeAssetReq = Extract<HostRequest, { type: 'transcribe_asset' }>;

interface ComposerIntakeBuckets {
  readonly assets: ComposerIntakeResult['assets'];
  readonly documents: ComposerIntakeResult['documents'];
  readonly folders: ComposerIntakeResult['folders'];
  readonly skipped: string[];
  mutated: boolean;
}

function intakeAuthorizedFolder(
  directory: string,
  targetPath: string,
  fallbackName: string,
  buckets: ComposerIntakeBuckets,
): void {
  try {
    const added = addAuthorizedFolder(directory, targetPath);
    const scanned = scanAuthorizedFolder(added);
    buckets.folders.push({
      id: scanned.id,
      name: scanned.name,
      mediaCount: scanned.mediaCount,
      docCount: scanned.docCount,
      source: scanned.source,
    });
    buckets.mutated = true;
  } catch {
    buckets.skipped.push(fallbackName);
  }
}

function intakeDocumentFile(
  targetPath: string,
  fallbackName: string,
  buckets: ComposerIntakeBuckets,
): void {
  try {
    const doc = readLocalDocumentFile(targetPath);
    buckets.documents.push({ name: doc.name, text: doc.text, bytes: doc.bytes });
  } catch {
    buckets.skipped.push(fallbackName);
  }
}

async function intakeMediaFile(input: {
  opened: OpenWork;
  targetPath: string;
  rawPath: string;
  kind: 'video' | 'image' | 'audio';
  buckets: ComposerIntakeBuckets;
}): Promise<void> {
  const { opened, targetPath, rawPath, kind, buckets } = input;
  const { editor } = opened;
  const { repo } = editor;
  try {
    const ingested = await ingestAsset(repo.directory, repo.work, targetPath, {
      type: 'import_asset',
      filePath: targetPath,
    });
    if (ingested.commands.length) editor.command(ingested.commands);
    opened.analysis.reconcile(repo.work.assets);
    buckets.assets.push({ assetId: ingested.asset.id, label: basename(rawPath), kind });
    buckets.mutated = true;
  } catch {
    buckets.skipped.push(basename(rawPath) || rawPath);
  }
}

async function intakeSingleComposerPath(
  opened: OpenWork,
  rawPath: string,
  buckets: ComposerIntakeBuckets,
): Promise<void> {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return;
  const fallbackName = basename(rawPath) || rawPath;
  let targetPath: string;
  let st;
  try {
    targetPath = realpathSync.native(rawPath);
    st = lstatSync(targetPath);
  } catch {
    buckets.skipped.push(fallbackName);
    return;
  }
  if (st.isDirectory()) {
    intakeAuthorizedFolder(opened.editor.repo.directory, targetPath, fallbackName, buckets);
    return;
  }
  if (!st.isFile()) {
    buckets.skipped.push(fallbackName);
    return;
  }
  const kind = classifyLocalFile(targetPath);
  if (kind === 'document') {
    intakeDocumentFile(targetPath, fallbackName, buckets);
    return;
  }
  if (kind === 'video' || kind === 'image' || kind === 'audio') {
    await intakeMediaFile({ opened, targetPath, rawPath, kind, buckets });
    return;
  }
  buckets.skipped.push(fallbackName);
}

/** 输入框直投文件/文件夹或打开原生选择器：媒体外部引用入库、文件夹加入授权目录、文稿提取正文。 */
export async function intakeComposerFiles(
  ctx: WorkbenchHostContext,
  input?: { paths?: string[]; mode?: 'files' | 'folder' },
): Promise<ComposerIntakeResult> {
  const opened = ctx.current;
  if (!opened) throw new Error('请先打开或新建一个作品');
  const mode = input?.mode ?? 'files';
  const rawPaths =
    input?.paths && input.paths.length > 0
      ? input.paths
      : ((await ctx.options.chooseComposerFiles?.(mode)) ?? []);
  if (rawPaths.length === 0) return ComposerIntakeResultSchema.parse({});
  const buckets: ComposerIntakeBuckets = {
    assets: [],
    documents: [],
    folders: [],
    skipped: [],
    mutated: false,
  };
  for (const rawPath of rawPaths.slice(0, 24)) {
    await intakeSingleComposerPath(opened, rawPath, buckets);
  }
  if (buckets.folders.length) invalidateAuthorizedFolders(ctx);
  if (buckets.mutated) ctx.broadcast();
  return ComposerIntakeResultSchema.parse({
    assets: buckets.assets,
    documents: buckets.documents,
    folders: buckets.folders,
    skipped: buckets.skipped,
  });
}

/** 将输入框粘贴的视觉参考图转存为当前作品正式图片素材，便于导演放入时间轴。 */
export async function savePastedImageAsset(
  ctx: WorkbenchHostContext,
  input: { name: string; mimeType: 'image/png' | 'image/jpeg'; data: string },
): Promise<{ assetId: string; label: string }> {
  const opened = ctx.current;
  if (!opened) throw new Error('请先打开或新建一个作品');
  const bytes = new Uint8Array(Buffer.from(input.data, 'base64'));
  if (bytes.byteLength === 0 || bytes.byteLength > 8 * 1024 * 1024) {
    throw new Error('参考图大小超出限制（上限 8 MB）');
  }
  const ext = input.mimeType === 'image/jpeg' ? '.jpg' : '.png';
  const baseName = input.name.replace(/[\\/]/g, '_').trim() || `参考图${ext}`;
  const filename = /\.(png|jpe?g)$/i.test(baseName) ? baseName : `${baseName}${ext}`;
  const ingested = await ingestGeneratedMedia(
    opened.editor.repo.directory,
    opened.editor.repo.work,
    { filename, kind: 'image', bytes },
  );
  if (ingested.commands.length) opened.editor.command(ingested.commands);
  opened.analysis.reconcile(opened.editor.repo.work.assets);
  ctx.broadcast();
  return { assetId: ingested.asset.id, label: filename };
}

/** 单文件入库并预热已核验身份缓存，避免首播、代理与后台分析重复整段哈希。 */
export async function importSingleAsset(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  path: string,
  req: ImportAssetReq,
): Promise<string> {
  const { editor, acp } = current;
  const work = editor.repo.work;
  const { asset, commands, verifiedIdentity } = await ingestAsset(
    editor.repo.directory,
    work,
    path,
    req,
  );
  assertWorkStillOpen(ctx, current, ctx.shutdown.signal);
  if (current.acp !== acp || editor.repo.work !== work) {
    throw new Error('导入期间作品已修改，请重试');
  }
  editor.command(commands);
  if (verifiedIdentity && (asset.kind === 'video' || asset.kind === 'audio')) {
    current.mediaSession.rememberVerifiedAsset(asset.id, asset.sha256, verifiedIdentity);
  }
  return asset.id;
}

async function importBatchFile(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  path: string,
  counts: { unsupported: number; unreadable: number },
): Promise<void> {
  assertWorkStillOpen(ctx, current, ctx.shutdown.signal);
  let file: string;
  try {
    if (!isAbsolute(path)) throw new Error('请选择本地文件');
    file = realpathSync.native(path);
    if (!lstatSync(file).isFile() || !mediaMime(file)) {
      counts.unsupported++;
      return;
    }
  } catch {
    counts.unreadable++;
    return;
  }
  try {
    await importSingleAsset(ctx, current, file, { type: 'import_asset' });
  } catch (error) {
    // 选好后原件仍可能被移走或没有读取权限。只跳过这一个原件，作品保存及会话错误照常上报。
    if (!(error instanceof Error && 'path' in error && error.path === file)) throw error;
    counts.unreadable++;
  }
}

/** 等待选择器或媒体探测时持有当前作品的生命周期。 */
async function importSelectedAsset(ctx: WorkbenchHostContext, req: ImportAssetReq): Promise<void> {
  const current = ctx.current;
  if (!current) throw new Error('请先打开作品');
  if (current.editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
  // 单文件调用仍支持宿主已有的指定轨道导入。多选和拖入只登记，绝不向时间轴提交片段。
  if (req.filePath) {
    await importSingleAsset(ctx, current, req.filePath, req);
    return;
  }
  const choose = ctx.options.chooseRequestFiles ?? chooseRequestFiles;
  const paths =
    req.filePaths ??
    (await choose({
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '图片、视频、音频与 3D 模型', extensions: MEDIA_EXTENSIONS }],
    }));
  if (!paths.length) return;
  delete current.importNotice;
  const counts = { unsupported: 0, unreadable: 0 };
  for (const path of paths) await importBatchFile(ctx, current, path, counts);
  const messages: string[] = [];
  if (counts.unsupported) messages.push(counts.unsupported + ' 个文件格式不支持');
  if (counts.unreadable) messages.push(counts.unreadable + ' 个文件无法读取');
  if (messages.length) current.importNotice = messages.join('，');
  ctx.broadcast();
}

export const mediaLifecycleHandlers = {
  import_asset: (ctx: WorkbenchHostContext, req: ImportAssetReq) =>
    ctx.sequence(() => importSelectedAsset(ctx, req)),
};

export const mediaWorkHandlers = {
  reveal_asset: (
    ctx: WorkbenchHostContext,
    current: OpenWork,
    req: Extract<HostRequest, { type: 'reveal_asset' }>,
  ) => {
    const repo = current.editor.repo;
    const asset = repo.work.assets.find((item) => item.id === req.assetId);
    if (!asset || !ctx.options.revealFileInExplorer) throw new Error('无法定位此素材');
    return ctx.options.revealFileInExplorer(registeredMediaPath(repo.directory, asset));
  },
  retry_asset_analysis: (_ctx: WorkbenchHostContext, current: OpenWork, req: RetryAnalysisReq) =>
    current.analysis.retry(req.assetId),
  transcribe_asset: (_ctx: WorkbenchHostContext, current: OpenWork, req: TranscribeAssetReq) =>
    current.analysis.transcribe(req.assetId),
};
