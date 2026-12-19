import { readFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import type { WorkDocument } from '@linetest/contracts';
import {
  inlineMediaImageKey,
  type InlineMediaRequest,
  type MediaSource,
  type PreparedWorkScenes,
  type MediaClicks,
  type MediaFrameImages,
} from '@linetest/scene-runtime';
import type { VerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';
import { workPath } from '../../../infra/acp-policy.js';
import {
  loadCompiledCustomScene,
  transpileCustomSceneSource,
} from '../../../infra/media/custom-scene-compiler.js';
import { captureEventsForPath } from '../../capture/index.js';
import {
  decodePortraitVideoFrame,
  mediaMime,
  OffscreenVideoDecoder,
  readAssetBytes,
  portraitMatteSource,
  resolvePortraitMatteFrame,
} from '../../media/index.js';
import type { CallPage } from './types.js';

/** 同一帧内原图和各抠像槽位共享一次源帧解码，页面由本次导出或抽检持有。 */
export interface FrameMediaTarget {
  purpose: 'inspect' | 'export';
  callPage: CallPage | undefined;
  frameImages: Record<string, Record<number, string>>;
  knownSizes: Record<string, MediaSource>;
}

/** 抠像源图与普通画面必须按同一帧率解释源帧号，缓存也以该帧率分隔。 */
export function sourceFps(prepared: PreparedWorkScenes, assetId: string) {
  return prepared.mediaSources[assetId]?.fps ?? prepared.fps;
}

/** 仅在视频已按当前权限登记时使用原件。代理抽检和无 FFmpeg 时保留原有的页面解码通道。 */
export async function loadPortraitVideoSource(
  state: {
    work: WorkDocument;
    prepared: PreparedWorkScenes;
    directory: string | undefined;
    signal: AbortSignal;
    ffmpeg: VerifiedFfmpeg | undefined;
    videoDecoder: OffscreenVideoDecoder;
    allowExternal: boolean;
  },
  { assetId, sourceFrame }: InlineMediaRequest,
  target: FrameMediaTarget,
) {
  const { directory, ffmpeg, work, signal } = state;
  if (!directory || !ffmpeg || !state.videoDecoder.has(assetId)) return;
  if (target.frameImages[assetId]?.[sourceFrame]) return;
  const asset = work.assets.find((item) => item.id === assetId);
  if (!asset || asset.kind !== 'video') return;
  const external = asset.location.kind === 'external';
  if (external && (!state.allowExternal || target.purpose !== 'export')) return;
  const file = external ? asset.location.path : workPath(directory, asset.location.path);
  const result = await decodePortraitVideoFrame({
    file,
    ffmpeg,
    fps: sourceFps(state.prepared, assetId),
    sourceFrame,
    signal,
  });
  if (!result) return;
  const { imageBytes, widthPx, heightPx } = result;
  (target.frameImages[assetId] ??= {})[sourceFrame] =
    'data:image/png;base64,' + imageBytes.toString('base64');
  target.knownSizes[assetId] = { widthPx, heightPx };
}

/** 在已解码的同帧上推理，源视频尚未就绪时交给缺帧检查统一诊断。 */
export async function loadInlineMatte(
  state: {
    work: WorkDocument;
    prepared: PreparedWorkScenes;
    directory: string | undefined;
    signal: AbortSignal;
  },
  inline: InlineMediaRequest,
  target: FrameMediaTarget,
) {
  const asset = state.work.assets.find((item) => item.id === inline.assetId);
  if (!inline.matte || !asset || (asset.kind !== 'image' && asset.kind !== 'video')) return;
  const sourceFrame = asset.kind === 'image' ? 0 : inline.sourceFrame;
  const key = inlineMediaImageKey(inline);
  const bucket = (target.frameImages[key] ??= {});
  if (bucket[sourceFrame] !== undefined) return;
  // 明确记录缺帧，避免同一视频同时引用第 0 帧时把它当成静态图片回退。
  bucket[sourceFrame] = '';
  const url = target.frameImages[asset.id]?.[sourceFrame];
  if (!url) return;
  const proxy =
    target.purpose === 'inspect' && asset.kind === 'video' && asset.location.kind === 'external';
  try {
    const result = await resolvePortraitMatteFrame({
      // 外部视频抽检只授权了作品内代理，不能让低清代理覆盖原片导出缓存。
      directory: proxy ? undefined : state.directory,
      asset,
      sourceFrame,
      fps: sourceFps(state.prepared, asset.id),
      mode: inline.matte,
      quality: inline.matteQuality,
      ...portraitMatteSource(url),
      callPage: target.callPage,
      signal: state.signal,
    });
    bucket[sourceFrame] = 'data:image/png;base64,' + Buffer.from(result.bytes).toString('base64');
  } catch (error) {
    state.signal.throwIfAborted();
    if (target.purpose === 'export') throw error;
  }
}

/** 读取单个帧素材的参数。 */
export interface ReadFrameAssetInput {
  readonly directory: string;
  readonly asset: WorkDocument['assets'][number];
  readonly path: string;
  readonly signal: AbortSignal;
  readonly allowExternal: boolean;
}

/** 维持作品内独立文件限制，外部登记图片则通过宿主复核内容指纹。 */
export async function readFrameAsset(input: ReadFrameAssetInput): Promise<Buffer> {
  const { directory, asset, path, signal, allowExternal } = input;
  if (asset.location.kind === 'external' && (allowExternal || asset.kind === 'image')) {
    return (await readAssetBytes(directory, asset, signal)).bytes;
  }
  const file = workPath(directory, path);
  const stat = statSync(file);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('素材必须是作品内的独立文件');
  return readFile(file, { signal });
}

interface CustomSceneLoadResult {
  readonly customScenes: Record<string, string>;
  readonly customSceneErrors: Record<string, string>;
  readonly hasSurfaceScene: boolean;
}

function compileSingleCustomScene(
  payload: { path: string; runtime?: 'svg' | 'html' | 'canvas2d' | 'three' | undefined },
  directory: string | undefined,
  stagedSources: ReadonlyMap<string, string> | undefined,
): string {
  const frozen = stagedSources?.get(payload.path);
  if (frozen !== undefined) {
    return transpileCustomSceneSource(frozen, payload.path, payload.runtime);
  }
  if (!directory || (stagedSources && payload.path.startsWith('scenes/.staging/'))) {
    throw new Error('未找到已校验源码');
  }
  return loadCompiledCustomScene(directory, payload.path, payload.runtime);
}

function loadCustomScenes(
  work: WorkDocument,
  directory: string | undefined,
  stagedSources: ReadonlyMap<string, string> | undefined,
): CustomSceneLoadResult {
  const customScenes: Record<string, string> = Object.create(null);
  const customSceneErrors: Record<string, string> = Object.create(null);
  let hasSurfaceScene = false;
  for (const clip of work.tracks.flatMap((t) => t.clips)) {
    const payload = clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
    if (payload?.kind !== 'custom_scene') continue;
    if (payload.runtime === 'canvas2d' || payload.runtime === 'three') hasSurfaceScene = true;
    if (payload.path in customScenes) continue;
    try {
      customScenes[payload.path] = compileSingleCustomScene(payload, directory, stagedSources);
    } catch (error) {
      customSceneErrors[payload.path] = error instanceof Error ? error.message : String(error);
    }
  }
  return { customScenes, customSceneErrors, hasSurfaceScene };
}

function activeMediaAssetIds(work: WorkDocument): Set<string> {
  const clips = work.tracks.flatMap((track) => track.clips);
  // 自定义画面（HTML / SVG）可通过 lt-asset:// 按帧动态引用任意已登记视觉素材，因此开放全部图片与视频资产句柄。
  const hasCustomScene = clips.some((clip) => {
    const payload = clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
    return payload?.kind === 'custom_scene';
  });
  if (hasCustomScene) {
    return new Set(
      work.assets
        .filter((asset) => asset.kind === 'image' || asset.kind === 'video')
        .map((asset) => asset.id),
    );
  }
  return new Set(
    clips.flatMap((clip) => {
      const payload = clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
      return payload?.kind === 'media' ? [payload.assetId] : [];
    }),
  );
}

interface LoadedAssetBuckets {
  readonly images: Record<string, MediaFrameImages[string]>;
  readonly clicks: Record<string, MediaClicks[string]>;
  readonly videoDecoder: OffscreenVideoDecoder;
  readonly surfaceAssets: Record<string, { mimeType: string; bytesBase64: string }>;
}

async function readBinaryAsset(input: ReadFrameAssetInput): Promise<Buffer | undefined> {
  try {
    return await readFrameAsset(input);
  } catch (error) {
    input.signal.throwIfAborted();
    // 抽检沿用缺帧告警，避免失效的外部图片阻断无关画面或泄露路径。导出仍须失败。
    if (
      input.allowExternal ||
      input.asset.location.kind !== 'external' ||
      input.asset.kind !== 'image'
    ) {
      throw error;
    }
    return undefined;
  }
}

interface MediaLoadContext {
  readonly directory: string;
  readonly signal: AbortSignal;
  readonly allowExternal: boolean;
  readonly activeAssets: ReadonlySet<string>;
  readonly hasSurfaceScene: boolean;
}

function isReadableBinaryAsset(
  asset: WorkDocument['assets'][number],
  mime: string | undefined,
): mime is string {
  if (!mime) return false;
  return (
    (asset.kind === 'image' && mime.startsWith('image/')) ||
    (asset.kind === 'model_3d' && mime.startsWith('model/'))
  );
}

async function storeBinaryAsset(
  asset: WorkDocument['assets'][number],
  meta: { path: string; mime: string; neededForSurface: boolean },
  ctx: MediaLoadContext,
  buckets: LoadedAssetBuckets,
): Promise<void> {
  const bytes = await readBinaryAsset({
    directory: ctx.directory,
    asset,
    path: meta.path,
    signal: ctx.signal,
    allowExternal: ctx.allowExternal,
  });
  if (!bytes) return;
  const bytesBase64 = bytes.toString('base64');
  if (asset.kind === 'image' && ctx.activeAssets.has(asset.id)) {
    buckets.images[asset.id] = { 0: 'data:' + meta.mime + ';base64,' + bytesBase64 };
  }
  if (meta.neededForSurface) {
    buckets.surfaceAssets[asset.id] = { mimeType: meta.mime, bytesBase64 };
  }
}

function resolveRelativeAssetPath(asset: WorkDocument['assets'][number], directory: string) {
  const path =
    asset.location.kind === 'external'
      ? relative(directory, asset.location.path).split(sep).join('/')
      : asset.location.path;
  // 图片仅按创作者登记项读取并核对指纹。外部模型仍限导出，旁车点击轨迹永不外查。
  const outside = isAbsolute(path) || path === '..' || path.startsWith('../');
  return { path, outside };
}

async function loadSingleMediaAsset(
  asset: WorkDocument['assets'][number],
  ctx: MediaLoadContext,
  buckets: LoadedAssetBuckets,
): Promise<void> {
  const neededForSurface =
    ctx.hasSurfaceScene && (asset.kind === 'image' || asset.kind === 'model_3d');
  const active = ctx.activeAssets.has(asset.id);
  if (!active && !neededForSurface) return;
  ctx.signal.throwIfAborted();

  const { path, outside } = resolveRelativeAssetPath(asset, ctx.directory);
  // 外部视频由解码器按登记指纹查找作品内代理，质检时不向它开放原件权限。
  if (outside && !ctx.allowExternal && asset.kind !== 'video' && asset.kind !== 'image') return;

  const mime = mediaMime(path);
  if (isReadableBinaryAsset(asset, mime)) {
    await storeBinaryAsset(asset, { path, mime, neededForSurface }, ctx, buckets);
  } else if (asset.kind === 'video' && active) {
    await buckets.videoDecoder.register(asset, ctx.directory, ctx.allowExternal, ctx.signal);
  }
  if (!outside && path.startsWith('assets/captures/')) {
    buckets.clicks[asset.id] = (
      await captureEventsForPath(ctx.directory, path, { signal: ctx.signal })
    ).clicks;
  }
}

/** 加载离屏渲染所需的图片、点击轨迹、视频解码器与自定义画面源码。 */
export async function loadFrameAssets(input: {
  work: WorkDocument;
  directory: string | undefined;
  signal: AbortSignal;
  allowExternal: boolean;
  stagedSources: ReadonlyMap<string, string> | undefined;
}) {
  const { work, directory, signal, allowExternal, stagedSources } = input;
  const buckets: LoadedAssetBuckets = {
    images: Object.create(null),
    clicks: Object.create(null),
    videoDecoder: new OffscreenVideoDecoder(),
    surfaceAssets: Object.create(null),
  };
  const { customScenes, customSceneErrors, hasSurfaceScene } = loadCustomScenes(
    work,
    directory,
    stagedSources,
  );
  if (!directory) {
    return { ...buckets, customScenes, customSceneErrors };
  }
  const activeAssets = activeMediaAssetIds(work);
  const ctx = { directory, signal, allowExternal, activeAssets, hasSurfaceScene };
  for (const asset of work.assets) {
    await loadSingleMediaAsset(asset, ctx, buckets);
  }
  return { ...buckets, customScenes, customSceneErrors };
}
