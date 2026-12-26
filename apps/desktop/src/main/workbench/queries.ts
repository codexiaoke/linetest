import { realpathSync } from 'node:fs';
import {
  AspectRatioSchema,
  AssetMatteRequestSchema,
  BgmPresetIdSchema,
  IdSchema,
  ProjectCoverKindSchema,
  ProxyDecodeFailureReportSchema,
  SfxPresetIdSchema,
  type ProjectCover,
  type ProjectCoverKind,
  type VideoProxyIndex,
} from '@linetest/contracts';
import { nativeCaptureRunner } from '../domains/capture/index.js';
import { registeredCaptureEvents } from '../domains/capture/index.js';
import { runExportPreflight } from '../domains/export/index.js';
import {
  decodePortraitVideoFrame,
  OffscreenVideoDecoder,
  portraitMatteSource,
  readAssetBytes,
  resolvePortraitMatteFrame,
  withAnalysisSource,
  type MediaStreamResolution,
} from '../domains/media/index.js';
import {
  readNarrationDraft,
  synthesizeBgmPreset,
  synthesizeSfxPreset,
} from '../domains/speech/index.js';
import {
  courseEpisodeDirectory,
  isDraftNarrationAsset,
  voiceExtractDraftId,
} from '../domains/work/index.js';
import { findVerifiedFfmpeg } from '../infra/media/ffmpeg-bin.js';
import { resolveCourseSnapshot } from './snapshot.js';
import type { WorkbenchHostContext } from './types.js';

function addCandidatePaths(allowed: Set<string>, candidate: string | undefined): void {
  if (!candidate) return;
  allowed.add(candidate);
  try {
    allowed.add(realpathSync.native(candidate));
  } catch {
    // 已删除或尚未就绪的历史目录仍保留原始登记值用于校验。
  }
}

function collectAllowedCoverPaths(ctx: WorkbenchHostContext, kind: ProjectCoverKind): Set<string> {
  const allowed = new Set<string>();
  const course = resolveCourseSnapshot(ctx.course);
  if (kind === 'course') {
    for (const entry of ctx.preferences.recentCourses) addCandidatePaths(allowed, entry.path);
    addCandidatePaths(allowed, course?.courseDirectory);
    return allowed;
  }
  for (const entry of ctx.preferences.recentWorks) addCandidatePaths(allowed, entry.path);
  addCandidatePaths(allowed, ctx.current?.editor.repo.directory);
  if (!course) return allowed;
  for (const episode of course.episodes) {
    try {
      addCandidatePaths(
        allowed,
        courseEpisodeDirectory(course.courseDirectory, episode.relativeDir),
      );
    } catch {
      // 忽略异常课节目录，避免阻断其他有效封面。
    }
  }
  return allowed;
}

/** 仅允许读取或修改已登记的最近作品/课程、当前打开作品及当前课程下课节的封面。 */
export function authorizeCoverDirectory(
  ctx: WorkbenchHostContext,
  kind: ProjectCoverKind,
  directory: string,
): string {
  const allowed = collectAllowedCoverPaths(ctx, kind);
  let canonical = directory;
  try {
    canonical = realpathSync.native(directory);
  } catch {
    // 目录不存在时仍必须先过白名单，防止枚举磁盘路径。
  }
  if (!allowed.has(directory) && !allowed.has(canonical)) {
    throw new Error('拒绝访问未登记作品或课程的封面路径');
  }
  return canonical;
}

/** 读取已登记作品或课程封面：优先自定义封面，缺省生成并缓存默认第一帧。 */
export async function readProjectCover(
  ctx: WorkbenchHostContext,
  rawKind: unknown,
  rawDirectory: unknown,
): Promise<ProjectCover | null> {
  if (ctx.closed) throw new Error('工作台已关闭');
  const kind = ProjectCoverKindSchema.parse(rawKind);
  const directory = authorizeCoverDirectory(ctx, kind, IdSchema.parse(rawDirectory));
  return ctx.covers.readCover(kind, directory);
}

/** 固定只读桥只接受当前作品的登记 ID，关键帧使用服务已核验的缓存键。 */
export async function readAssetUnderstanding(
  ctx: WorkbenchHostContext,
  raw: unknown,
  includeKeyframes: unknown = true,
) {
  const id = IdSchema.parse(raw);
  if (typeof includeKeyframes !== 'boolean') throw new Error('关键帧读取选项无效');
  await ctx.waitLifecycle();
  if (!ctx.current || ctx.closed) throw new Error('请先打开作品');
  return ctx.current.analysis.readDetail(id, includeKeyframes);
}

/** 正式素材按清单寻址；待审配音仅在工作台正在试看该卡时可读取。 */
export async function readAsset(ctx: WorkbenchHostContext, raw: unknown) {
  const id = IdSchema.parse(raw);
  await ctx.waitLifecycle();
  const opened = ctx.current;
  const editor = opened?.editor;
  if (!opened || !editor || ctx.closed) throw new Error('请先打开作品');
  const { repo } = editor;
  const asset = opened.mediaSession.findActiveAsset(id);
  if (!asset) throw new Error('素材未登记');
  if (voiceExtractDraftId.test(id) && !repo.work.assets.some((item) => item.id === id)) {
    return { mimeType: 'audio/wav', bytes: new Uint8Array(editor.readPreviewVoice(id)) };
  }
  if (isDraftNarrationAsset(id) && !repo.work.assets.some((item) => item.id === id)) {
    const { wav } = readNarrationDraft(repo.directory, id);
    return { mimeType: 'audio/wav', bytes: new Uint8Array(wav) };
  }
  const { mimeType, bytes } = await readAssetBytes(repo.directory, asset);
  if (
    ctx.closed ||
    ctx.current !== opened ||
    opened.mediaSession.findActiveAsset(id)?.sha256 !== asset.sha256
  ) {
    throw new Error('读取期间作品或素材登记已变更');
  }
  return { mimeType, bytes: new Uint8Array(bytes) };
}

/** 源帧和模型只在宿主及离屏页传递。完成后再次校验当前作品和登记项，丢弃切换前的结果。 */
export async function readAssetMatte(ctx: WorkbenchHostContext, raw: unknown) {
  const { assetId, frameIndex, matte, matteQuality } = AssetMatteRequestSchema.parse(raw);
  await ctx.waitLifecycle();
  const opened = ctx.current;
  if (!opened || ctx.closed) throw new Error('请先打开作品');
  const asset = opened.mediaSession.findActiveAsset(assetId);
  if (!asset || (asset.kind !== 'image' && asset.kind !== 'video')) {
    throw new Error('人像抠像仅支持已登记的图片或视频');
  }
  const { directory, work } = opened.editor.repo;
  const { signal } = opened.media;
  const sourceFrame = asset.kind === 'image' ? 0 : frameIndex;
  const still = asset.kind === 'image' ? await readAssetBytes(directory, asset, signal) : undefined;
  const result = await resolvePortraitMatteFrame({
    directory,
    asset,
    signal,
    sourceFrame,
    fps: work.fps,
    mode: matte,
    quality: matteQuality,
    async loadImage(callPage) {
      if (still) return { imageBytes: still.bytes, mimeType: still.mimeType };
      // 命中抠像缓存时无需启动解码器。未命中复用媒体会话的原件指纹核验与取帧后文件身份检查。
      return withAnalysisSource(
        { directory, mediaSession: opened.mediaSession },
        asset,
        signal,
        async (file) => {
          const ffmpeg = await findVerifiedFfmpeg(ctx.preferences.ffmpegPath, signal).catch(
            () => undefined,
          );
          if (ffmpeg) {
            const frame = await decodePortraitVideoFrame({
              file,
              ffmpeg,
              fps: work.fps,
              sourceFrame,
              signal,
            });
            if (frame) return frame;
          }
          const decoder = new OffscreenVideoDecoder();
          await decoder.register(asset, directory, true, signal);
          const data = await decoder.decodeFrame({
            assetId,
            sourceFrame,
            fps: work.fps,
            signal,
            callPage,
            purpose: asset.location.kind === 'external' ? 'export' : 'inspect',
          });
          if (!data) throw new Error('人像抠像无法解码视频源帧');
          return portraitMatteSource(data);
        },
      );
    },
  });
  const current = opened.mediaSession.findActiveAsset(assetId);
  if (
    ctx.closed ||
    ctx.current !== opened ||
    current?.sha256 !== asset.sha256 ||
    current.location.kind !== asset.location.kind ||
    current.location.path !== asset.location.path
  ) {
    throw new Error('读取期间作品或素材登记已变更');
  }
  return { mimeType: result.mimeType, bytes: new Uint8Array(result.bytes) };
}

/** 模板预览、作品素材与已导出成片分开鉴权，首页没有打开作品时也可浏览本机模板。 */
export async function resolveMediaStream(
  ctx: WorkbenchHostContext,
  kind: 'asset' | 'proxy' | 'guide' | 'export',
  rawAssetId: string,
  signal?: AbortSignal,
): Promise<MediaStreamResolution> {
  if (kind === 'guide') {
    if (ctx.closed) return { status: 'forbidden' };
    return ctx.creativeGuides.openPreview(rawAssetId);
  }
  const parsedId = IdSchema.safeParse(rawAssetId);
  if (!parsedId.success) return { status: 'not_found' };
  await ctx.waitLifecycle();
  const opened = ctx.current;
  if (!opened || ctx.closed) return { status: 'forbidden' };
  if (kind === 'export') {
    const job = opened.editor.repo.index.jobs().find((item) => item.id === parsedId.data);
    if (!job || job.kind !== 'export' || job.state.status !== 'completed' || !job.state.outputPath)
      return { status: 'not_found' };
    return opened.mediaSession.resolveExportedStream(job.state.outputPath);
  }
  return opened.mediaSession.resolveMediaStream(kind, parsedId.data, signal);
}

/** 读取当前打开作品中已就绪视频代理的 v2 帧映射索引，不包含任何磁盘路径；磁盘校验失败时触发坏损自愈。 */
export async function readVideoProxyIndex(
  ctx: WorkbenchHostContext,
  raw: unknown,
): Promise<VideoProxyIndex> {
  const id = IdSchema.parse(raw);
  await ctx.waitLifecycle();
  const opened = ctx.current;
  if (!opened || ctx.closed) throw new Error('请先打开作品');
  return opened.mediaSession.readVideoProxyIndex(id);
}

/** 接收渲染进程上报的代理解码永久失败事件，按内容哈希复核后自愈或标记失败。 */
export async function reportProxyDecodeFailure(
  ctx: WorkbenchHostContext,
  raw: unknown,
): Promise<void> {
  const { assetId, sourceSha256 } = ProxyDecodeFailureReportSchema.parse(raw);
  await ctx.waitLifecycle();
  const opened = ctx.current;
  if (!opened || ctx.closed) return;
  return opened.mediaSession.reportProxyDecodeFailure(assetId, sourceSha256);
}

/** 内置预设在进程内按枚举缓存，调用方只收到独立字节副本。 */
export function previewAudioPreset(
  ctx: WorkbenchHostContext,
  rawKind: unknown,
  rawPresetId: unknown,
) {
  if (ctx.closed) throw new Error('工作台已关闭');
  if (rawKind !== 'sfx' && rawKind !== 'bgm') throw new Error('找不到音频预设类型');
  const id =
    rawKind === 'sfx' ? SfxPresetIdSchema.parse(rawPresetId) : BgmPresetIdSchema.parse(rawPresetId);
  const key = rawKind + ':' + id;
  let audio = ctx.presetAudio.get(key);
  if (!audio) {
    const { wav } =
      rawKind === 'sfx'
        ? synthesizeSfxPreset(SfxPresetIdSchema.parse(id))
        : synthesizeBgmPreset(BgmPresetIdSchema.parse(id));
    audio = { mimeType: 'audio/wav', bytes: wav };
    ctx.presetAudio.set(key, audio);
  }
  return { ...audio, bytes: new Uint8Array(audio.bytes) };
}

/** 导出前只读预检：检查素材缺失/指纹、授权状态、自定义画面编译与关键帧排版。 */
export async function preflightExport(ctx: WorkbenchHostContext, raw?: unknown) {
  const aspectRatios = raw === undefined ? undefined : AspectRatioSchema.array().min(1).parse(raw);
  await ctx.waitLifecycle();
  const opened = ctx.current;
  const repo = opened?.editor.repo;
  if (!opened || !repo || ctx.closed) throw new Error('请先打开作品');
  return runExportPreflight(repo.work, repo.directory, {
    aspectRatios: aspectRatios ?? [repo.work.aspectRatio],
    signal: ctx.shutdown.signal,
    analysis: opened.analysis,
  });
}

/** 系统只读枚举随工作台退出取消；路径绝不由 renderer 提供。 */
export async function listCaptureWindows(ctx: WorkbenchHostContext) {
  ctx.shutdown.signal.throwIfAborted();
  return (ctx.options.captureRunner ?? nativeCaptureRunner).list(ctx.shutdown.signal);
}

/** 对当前正式作品按 ID 查找，缺少旁车时返回空事件文档。 */
export async function readCaptureEvents(ctx: WorkbenchHostContext, raw: unknown) {
  const id = IdSchema.parse(raw);
  await ctx.waitLifecycle();
  const repo = ctx.current?.editor.repo;
  if (!repo || ctx.closed) throw new Error('请先打开作品');
  const asset = repo.work.assets.find((a) => a.id === id);
  if (!asset) throw new Error('素材未登记');
  const events = await registeredCaptureEvents(repo.directory, asset);
  const unchanged = repo.work.assets.some(
    (a) =>
      a.id === id &&
      a.sha256 === asset.sha256 &&
      a.location.path === asset.location.path &&
      a.location.kind === asset.location.kind,
  );
  if (ctx.closed || ctx.current?.editor.repo !== repo || !unchanged) {
    throw new Error('读取期间作品或素材登记已变更');
  }
  return events;
}
