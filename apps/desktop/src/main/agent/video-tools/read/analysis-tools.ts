import { readFileSync } from 'node:fs';
import type { AssetRecord, AssetUnderstanding, VideoToolInput } from '@linetest/contracts';
import { normalizeTranscriptText, TICKS_PER_SECOND, VideoToolSchemas } from '@linetest/contracts';
import {
  initialAnalysisStatus,
  mediaMime,
  readAssetBytes,
  type AssetAnalysisService,
} from '../../../domains/media/index.js';
import { isSupportedDocumentFile, readLocalDocumentFile } from '../../../domains/work/index.js';
import { awaitToolJob, directorAssetPath, type ToolContext } from '../tool-context.js';

function formatAssetTranscript(
  transcript: AssetUnderstanding['transcript'],
  includeWords: boolean | undefined,
) {
  if (transcript.status !== 'done') return transcript;
  const engine = transcript.result.engine;
  return {
    status: transcript.status,
    // 第三方可把本机模型文件路径写入引擎元数据，工具只需显示名称。
    engine: engine && {
      name: engine.name.split(/[\\/]/).filter(Boolean).at(-1) ?? '识别引擎',
      model: engine.model.split(/[\\/]/).filter(Boolean).at(-1) ?? '本地模型',
    },
    segments: transcript.result.segments.map(({ words, ...s }) =>
      includeWords ? { ...s, words } : s,
    ),
  };
}

async function loadContactSheetIfWanted(
  ctx: ToolContext,
  service: AssetAnalysisService,
  assetId: string,
  shouldLoad: boolean,
) {
  if (!shouldLoad) return {};
  return awaitToolJob(
    ctx,
    ctx.queue.enqueue({ kind: 'inspect_frames', title: '查看素材关键帧拼图' }, (signal) =>
      service.contactSheet(assetId, signal),
    ),
  );
}

async function buildAnalyzedAssetOutput(
  ctx: ToolContext,
  service: AssetAnalysisService,
  asset: AssetRecord,
  input: VideoToolInput<'inspect_asset'>,
) {
  const message = input.retryAnalysis
    ? await service.retry(asset.id, 'director', ctx.request)
    : undefined;
  ctx.request.throwIfAborted();
  const analysis = service.status(asset.id);
  if (!analysis) {
    throw new Error(
      '找不到这个素材，或素材分析服务还没准备好。先用 get_work_outline（includeAssets: true）确认素材 ID。',
    );
  }
  const result = service.understanding(asset.id);
  const sourceFrames = input.frameAtSec
    ? await extractFrames(ctx, asset.id, input.frameAtSec)
    : undefined;
  const base = {
    ...(sourceFrames && { sourceFrames }),
    assetId: asset.id,
    ...directorAssetPath(asset),
    analysis,
    ...(message && { message }),
    durationTicks: result?.durationTicks ?? asset.durationTicks,
  };
  if (!result) return VideoToolSchemas.inspect_asset.output.parse(base);

  const shouldLoadSheet =
    input.include?.keyframes !== false &&
    result.keyframes.length > 0 &&
    (!input.retryAnalysis || analysis.status === 'done');
  const sheet = await loadContactSheetIfWanted(ctx, service, asset.id, shouldLoadSheet);
  return VideoToolSchemas.inspect_asset.output.parse({
    ...base,
    ...sheet,
    shots: result.shots.map((s) => ({
      ...s,
      startSec: s.startTick / TICKS_PER_SECOND,
      endSec: s.endTick / TICKS_PER_SECOND,
    })),
    audio: result.audio,
    transcript: formatAssetTranscript(result.transcript, input.include?.words),
  });
}

/** 查询只使用已经完成的分析，不等待后台队列。外部原件只显示文件名，缓存位置不进入返回值。 */
export async function inspectAssetTool(ctx: ToolContext, input: VideoToolInput<'inspect_asset'>) {
  const { assetId, folderId, relativePath } = input;
  if (folderId && relativePath) return inspectAuthorizedFolderFile(ctx, folderId, relativePath);
  if (!assetId) throw new Error('请传 assetId，或同时传 folderId 与 relativePath');

  const service = ctx.services.analysis;
  const asset = ctx.work.assets.find((a) => a.id === assetId);
  if (asset?.kind === 'image') return inspectImageAsset(ctx, asset);
  if (!asset || !service) {
    throw new Error(
      '找不到这个素材，或素材分析服务还没准备好。先用 get_work_outline（includeAssets: true）确认素材 ID。',
    );
  }
  return buildAnalyzedAssetOutput(ctx, service, asset, input);
}

// 从用户已授权文件夹读取文稿正文或预览图片，无需先导入时间轴。
async function inspectAuthorizedFolderFile(
  ctx: ToolContext,
  folderId: string,
  relativePath: string,
) {
  if (!ctx.services.resolveAuthorizedFile) {
    throw new Error('当前作品尚未配置授权素材文件夹');
  }
  const resolved = ctx.services.resolveAuthorizedFile(folderId, relativePath);
  if (isSupportedDocumentFile(resolved.absolutePath)) {
    const doc = readLocalDocumentFile(resolved.absolutePath);
    return VideoToolSchemas.inspect_asset.output.parse({
      folderId: resolved.folder.id,
      relativePath: resolved.relativePath,
      documentText: doc.text,
      ...(doc.truncated && { truncated: true }),
      analysis: {
        status: 'skipped',
        shotCount: 0,
        transcriptStatus: 'not_applicable',
      },
    });
  }
  const mime = mediaMime(resolved.absolutePath);
  if (mime?.startsWith('image/')) {
    const job = ctx.queue.enqueue(
      { kind: 'inspect_frames', title: '预览授权目录图片' },
      async (signal) => {
        if (!ctx.inspector.inspectImage) throw new Error('离屏图片解码尚未接通');
        const bytes = new Uint8Array(readFileSync(resolved.absolutePath));
        return await ctx.inspector.inspectImage(bytes, signal);
      },
    );
    const { width, height, data } = await awaitToolJob(ctx, job);
    return VideoToolSchemas.inspect_asset.output.parse({
      folderId: resolved.folder.id,
      relativePath: resolved.relativePath,
      analysis: {
        status: 'skipped',
        shotCount: 0,
        transcriptStatus: 'not_applicable',
      },
      image: { mimeType: 'image/jpeg', data },
      imageSize: { width, height },
    });
  }
  throw new Error(
    '音视频文件请先用 add_media（source: local）加入作品，再调用 inspect_asset 查看镜头与转写。',
  );
}

// 静态图没有时间轴，跳过分析、重试和视频取帧，直接按登记指纹读取。
async function inspectImageAsset(ctx: ToolContext, asset: AssetRecord) {
  const job = ctx.queue.enqueue(
    { kind: 'inspect_frames', title: '查看图片素材' },
    async (signal) => {
      if (!ctx.inspector.inspectImage) throw new Error('离屏图片解码尚未接通');
      try {
        const { bytes, mimeType } = await readAssetBytes(ctx.editor.repo.directory, asset, signal);
        if (!mimeType.startsWith('image/')) throw new Error('素材格式不匹配');
        return await ctx.inspector.inspectImage(bytes, signal);
      } catch {
        signal.throwIfAborted();
        // 磁盘错误可能包含宿主路径，不能原样返回给导演。
        throw new Error('无法读取图片，请检查原件是否损坏或已更换');
      }
    },
  );
  const { width, height, data } = await awaitToolJob(ctx, job);
  return VideoToolSchemas.inspect_asset.output.parse({
    assetId: asset.id,
    ...directorAssetPath(asset),
    analysis: ctx.services.analysis?.status(asset.id) ?? initialAnalysisStatus(asset),
    image: { mimeType: 'image/jpeg', data },
    imageSize: { width, height },
  });
}

/** 原片抽帧沿用宿主任务的取消与断线机制，不需要时间轴片段或修改卡。 */
async function extractFrames(ctx: ToolContext, assetId: string, times: number[]) {
  const service = ctx.services.analysis;
  if (!service) throw new Error('素材理解服务未就绪');
  return awaitToolJob(
    ctx,
    ctx.queue.enqueue({ kind: 'inspect_frames', title: '抽取素材原片画面' }, (signal) =>
      service.sourceFrames(assetId, times, signal),
    ),
  );
}

interface TranscriptMatch {
  assetId: string;
  path: string;
  external?: true;
  segmentIndex: number;
  startTick: number;
  endTick: number;
  text: string;
  before: string | undefined;
  after: string | undefined;
}

function collectSegmentMatches(
  asset: AssetRecord,
  segments: ReadonlyArray<{ startTick: number; endTick: number; text: string }>,
  needle: string,
  state: { matches: TranscriptMatch[]; limit: number },
) {
  for (const [i, s] of segments.entries()) {
    if (state.matches.length >= state.limit) break;
    if (!normalizeTranscriptText(s.text).includes(needle)) continue;
    state.matches.push({
      assetId: asset.id,
      ...directorAssetPath(asset),
      segmentIndex: i,
      startTick: s.startTick,
      endTick: s.endTick,
      text: s.text,
      before: segments[i - 1]?.text,
      after: segments[i + 1]?.text,
    });
  }
}

/** 在当前选定素材中统计转写覆盖范围，即使命中数已达上限也计入后续已转写素材。 */
export function searchAssetsTool(ctx: ToolContext, input: VideoToolInput<'search_assets'>) {
  const { assetIds, query, limit } = input;
  const needle = normalizeTranscriptText(query);
  if (!needle) throw new Error('查询需包含空白和标点以外的文字');
  const selected = assetIds && new Set(assetIds);
  const matches: TranscriptMatch[] = [];
  let total = 0;
  let transcribed = 0;
  for (const asset of ctx.work.assets) {
    if ((selected && !selected.has(asset.id)) || (asset.kind !== 'audio' && asset.kind !== 'video'))
      continue;
    total++;
    const result = ctx.services.analysis?.understanding(asset.id);
    if (result?.transcript.status !== 'done') continue;
    transcribed++;
    collectSegmentMatches(asset, result.transcript.result.segments, needle, { matches, limit });
  }
  return VideoToolSchemas.search_assets.output.parse({
    matches,
    transcribed,
    total,
    coverage: '已转写 ' + transcribed + ' 个素材 / 共 ' + total + ' 个视听素材',
  });
}
