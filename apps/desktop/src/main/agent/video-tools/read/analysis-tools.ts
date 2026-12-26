import { ticksToSec } from '@linetest/core';
import { importOrGenerateMediaTool } from '../propose/media-assets.js';
import { readFileSync } from 'node:fs';
import type { AssetRecord, AssetUnderstanding, VideoToolInput } from '@linetest/contracts';
import {
  normalizeTranscriptText,
  type TickRange,
  type VideoToolOutput,
  type VisualNote,
} from '@linetest/contracts';
import {
  initialAnalysisStatus,
  mediaMime,
  readAssetBytes,
  type AssetAnalysisService,
} from '../../../domains/media/index.js';
import { isSupportedDocumentFile, readLocalDocumentFile } from '../../../domains/work/index.js';
import { directorAssetLocalPath } from '../asset-local-path.js';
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

type Input = VideoToolInput<'inspect_media'>;

function seconds({ startTick, endTick }: TickRange) {
  return { inSec: ticksToSec(startTick), outSec: ticksToSec(endTick) };
}

async function saveNotes(ctx: ToolContext, assetId: string, { shotNotes, visualNote }: Input) {
  const notes: Record<number, VisualNote> = {};
  for (const [key, value] of Object.entries(shotNotes ?? {})) {
    const index = Number(key);
    if (!Number.isSafeInteger(index) || index < 0 || String(index) !== key)
      throw new Error('场记镜头序号必须是非负整数');
    notes[index] = value;
  }
  const saved = await ctx.services.analysis?.saveVisualNotes(
    assetId,
    { ...(visualNote && { visualNote }), ...(shotNotes && { shotNotes: notes }) },
    ctx.request,
  );
  if (!saved) throw new Error('场记未保存，请等待图片或视频分析完成后再试');
  return saved;
}

async function visualMedia(
  ctx: ToolContext,
  asset: AssetRecord,
  input: Input,
  result?: AssetUnderstanding,
) {
  if (asset.kind === 'image') return inspectImageAsset(ctx, asset);
  const service = ctx.services.analysis;
  if (asset.kind !== 'video' || !service) return {};
  const sourceFrames = input.framesAtSec
    ? await extractFrames(ctx, asset.id, input.framesAtSec)
    : undefined;
  const sheet = await loadContactSheetIfWanted(
    ctx,
    service,
    asset.id,
    Boolean(result?.keyframes.length && (input.includeContactSheet ?? !sourceFrames)),
  );
  return { ...sheet, ...(sourceFrames && { sourceFrames }) };
}

/** 写入前要求唯一的素材目标，避免组合请求只执行检索却让导演误以为场记已保存。 */
export async function inspectMediaTool(ctx: ToolContext, input: Input) {
  const { importFrom, query, assetId, folderId, relativePath } = input;
  const writing = input.visualNote || input.shotNotes;
  if (writing && (!assetId || importFrom || query || folderId))
    throw new Error('保存场记请单独指定 assetId');
  if (importFrom) return importOrGenerateMediaTool(ctx, importFrom);
  if (query) return searchAssetsTool(ctx, input, query);
  if (folderId && relativePath) return inspectAuthorizedFolderFile(ctx, folderId, relativePath);
  return inspectAsset(ctx, input, Boolean(writing));
}

function assetDurationFields(durationTicks?: number) {
  return durationTicks ? { durationTicks, durationSec: ticksToSec(durationTicks) } : {};
}

async function inspectAsset(ctx: ToolContext, input: Input, writing: boolean) {
  const { assetId } = input;
  const asset = ctx.work.assets.find((a) => a.id === assetId);
  const service = ctx.services.analysis;
  if (!asset || (!service && asset.kind !== 'image'))
    throw new Error('找不到这个素材，或素材分析服务还没准备好。先用 inspect_work 确认素材 ID。');
  const result = writing ? await saveNotes(ctx, asset.id, input) : service?.understanding(asset.id);
  const message = input.retryAnalysis
    ? await service?.retry(asset.id, 'director', ctx.request)
    : undefined;
  ctx.request.throwIfAborted();
  const localPath = directorAssetLocalPath(ctx, asset);
  return {
    assetId,
    kind: asset.kind,
    ...directorAssetPath(asset),
    ...(localPath ? { localPath } : {}),
    analysis: service?.status(asset.id) ?? initialAnalysisStatus(asset),
    ...(message && { message }),
    ...assetDurationFields(result?.durationTicks ?? asset.durationTicks),
    ...(await visualMedia(ctx, asset, input, result)),
    ...(result && details(result, input.includeWords)),
  };
}

function details(result: AssetUnderstanding, includeWords?: boolean) {
  return {
    composition: result.composition,
    visualNote: result.visualNote,
    cleanSegments: result.cleanSegments?.map((s) => ({ ...seconds(s), text: s.text })),
    shots: result.shots.map((s) => ({
      ...s,
      startSec: ticksToSec(s.startTick),
      endSec: ticksToSec(s.endTick),
      usableRangesSec: s.usableRanges?.map(seconds),
    })),
    audio: result.audio,
    transcript: formatAssetTranscript(result.transcript, includeWords),
  };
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
  // 未入库的授权文件没有分析任务，预览只返回本次读取的数据。
  const analysis = {
    status: 'skipped',
    progress: 0,
    shotCount: 0,
    segmentCount: 0,
    transcriptStatus: 'not_applicable',
  };
  if (isSupportedDocumentFile(resolved.absolutePath)) {
    const doc = readLocalDocumentFile(resolved.absolutePath);
    return {
      folderId: resolved.folder.id,
      relativePath: resolved.relativePath,
      ...(ctx.services.exposeLocalPaths ? { localPath: resolved.absolutePath } : {}),
      documentText: doc.text,
      ...(doc.truncated && { truncated: true }),
      analysis,
    };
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
    return {
      folderId: resolved.folder.id,
      relativePath: resolved.relativePath,
      kind: 'image' as const,
      ...(ctx.services.exposeLocalPaths ? { localPath: resolved.absolutePath } : {}),
      analysis,
      image: { mimeType: 'image/jpeg', data },
      imageSize: { width, height },
    };
  }
  if (ctx.services.exposeLocalPaths && (mime?.startsWith('audio/') || mime?.startsWith('video/'))) {
    return {
      folderId: resolved.folder.id,
      relativePath: resolved.relativePath,
      kind: mime.startsWith('audio/') ? ('audio' as const) : ('video' as const),
      localPath: resolved.absolutePath,
      analysis,
      message:
        '本地通道可直接读取 localPath 分析原件；如需纳入时间轴或使用内置镜头/台词分析，请先用 inspect_media 的 importFrom 导入作品。',
    };
  }
  throw new Error(
    '音视频文件请先用 inspect_media 的 importFrom 加入作品，再调用 inspect_media 查看镜头与转写。',
  );
}

// 静态图没有时间轴，跳过视频取帧，直接按登记指纹读取。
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
  return {
    image: { mimeType: 'image/jpeg', data },
    imageSize: { width, height },
  };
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

type Match = Extract<VideoToolOutput<'inspect_media'>, { matches: unknown }>['matches'][number];

function* searchable(result: AssetUnderstanding) {
  if (result.transcript.status === 'done') {
    const { segments } = result.transcript.result;
    for (const [i, s] of segments.entries())
      yield {
        matchKind: 'transcript' as const,
        segmentIndex: i,
        ...seconds(s),
        text: s.text,
        before: segments[i - 1]?.text,
        after: segments[i + 1]?.text,
      };
  }
  if (result.visualNote)
    yield {
      matchKind: 'visual_note' as const,
      text: noteText(result.visualNote),
      inSec: 0,
      outSec: ticksToSec(result.durationTicks ?? 0),
    };
  for (const shot of result.shots) {
    if (shot.visualNote)
      yield {
        matchKind: 'visual_note' as const,
        shotIndex: shot.index,
        ...seconds(shot),
        text: noteText(shot.visualNote),
      };
  }
}

function noteText(note: VisualNote) {
  return [note.summary, ...(note.subjects ?? []), note.action, note.visibleText]
    .filter(Boolean)
    .join(' ');
}

/** 命中上限仅截断结果，转写覆盖率仍按全部选中音视频统计。 */
function searchAssetsTool(ctx: ToolContext, { assetIds, limit }: Input, query: string) {
  const needle = normalizeTranscriptText(query);
  if (!needle) throw new Error('查询需包含空白和标点以外的文字');
  const selected = new Set(assetIds);
  const matches: Match[] = [];
  let total = 0,
    transcribed = 0;
  const assets = ctx.work.assets.filter((asset) => !selected.size || selected.has(asset.id));
  for (const asset of assets) {
    const result = ctx.services.analysis?.understanding(asset.id);
    if (asset.kind === 'audio' || asset.kind === 'video') {
      total++;
      if (result?.transcript.status === 'done') transcribed++;
    }
    if (!result || matches.length >= limit) continue;
    const location = directorAssetPath(asset);
    const localPath = directorAssetLocalPath(ctx, asset);
    for (const entry of searchable(result)) {
      if (!normalizeTranscriptText(entry.text).includes(needle)) continue;
      matches.push({
        assetId: asset.id,
        ...('external' in location ? { externalFileName: location.path } : { path: location.path }),
        ...(localPath ? { localPath } : {}),
        ...entry,
      });
      if (matches.length >= limit) break;
    }
  }
  return {
    matches,
    transcribed,
    total,
    coverage: '已转写 ' + transcribed + ' 个素材 / 共 ' + total + ' 个视听素材',
  };
}
