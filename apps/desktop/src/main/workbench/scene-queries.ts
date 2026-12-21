import {
  HtmlLayoutQuerySchema,
  IdSchema,
  type CustomSceneRuntime,
  type HtmlLayoutResponse,
  type WorkDocument,
} from '@linetest/contracts';
import { evalFrame, htmlPlaybackLayoutKey, prepareWorkScenes } from '@linetest/scene-runtime';
import {
  loadCompiledCustomScene,
  loadRawCustomScene,
  transpileCustomSceneSource,
  validateCustomScenePath,
} from '../infra/media/custom-scene-compiler.js';
import { sha256 } from '../infra/media/scene-files.js';
import type { OpenWork, WorkbenchHostContext } from './types.js';

function findReferencedSceneRuntime(
  work: WorkDocument,
  scenePath: string,
): CustomSceneRuntime | undefined {
  for (const clip of work.tracks.flatMap((track) => track.clips)) {
    const matched = clip.takes.find(
      (take) => take.payload.kind === 'custom_scene' && take.payload.path === scenePath,
    );
    if (matched?.payload.kind === 'custom_scene') {
      return matched.payload.runtime ?? 'svg';
    }
  }
  return undefined;
}

function projectTakeSelection(work: WorkDocument, clipId: string, takeId: string): WorkDocument {
  const clip = work.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  if (!clip || clip.activeTakeId === takeId) return work;
  return {
    ...work,
    tracks: work.tracks.map((track) => ({
      ...track,
      clips: track.clips.map((c) => (c === clip ? { ...c, activeTakeId: takeId } : c)),
    })),
  };
}

function resolveHtmlTakeSource(
  editor: OpenWork['editor'],
  work: WorkDocument,
  query: { clipId: string; takeId: string },
): { path: string; source: string } | null {
  const clip = work.tracks.flatMap((t) => t.clips).find((c) => c.id === query.clipId);
  const payload = clip?.takes.find((t) => t.id === query.takeId)?.payload;
  if (!clip || payload?.kind !== 'custom_scene' || payload.runtime !== 'html') return null;
  const staged = editor.previewSource(payload.path);
  const source =
    staged === undefined
      ? loadCompiledCustomScene(editor.repo.directory, payload.path, 'html')
      : transpileCustomSceneSource(staged, payload.path, 'html');
  return { path: payload.path, source };
}

async function evaluateHtmlLayout(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  query: { clipId: string; takeId: string; frameIndex: number },
  signal: AbortSignal,
): Promise<HtmlLayoutResponse | null> {
  if (!ctx.options.frames?.measureHtml) return null;
  const { editor } = current;
  const { work, timeline } = editor.view();
  const resolved = resolveHtmlTakeSource(editor, work, query);
  if (!resolved) return null;
  const projection = projectTakeSelection(work, query.clipId, query.takeId);
  const scene = await prepareWorkScenes(projection, timeline);
  signal.throwIfAborted();
  const portrait = work.aspectRatio === '9:16';
  const view = {
    aspectRatio: work.aspectRatio,
    widthPx: portrait ? 1080 : 1920,
    heightPx: portrait ? 1920 : 1080,
  };
  const frame = evalFrame(
    scene,
    query.frameIndex,
    { ...view, overlayClipIds: new Set([query.clipId]) },
    {},
    { [resolved.path]: resolved.source },
  );
  const probe = frame.layers[0]?.htmlProbe;
  if (!probe?.required && !probe?.arrival) return null;
  const layout = await ctx.options.frames.measureHtml(resolved.source, view, probe, signal);
  if (!layout || signal.aborted || current !== ctx.current || editor.view().work !== work) {
    return null;
  }
  return { digest: sha256(htmlPlaybackLayoutKey(probe)), layout };
}

/** A/B 只允许指定当前投影片段内的候选。按候选取消过期预览，不改变已采用版本和共享时间轴。 */
async function readHtmlLayout(
  ctx: WorkbenchHostContext,
  raw: unknown,
): Promise<HtmlLayoutResponse | null> {
  const parsed = HtmlLayoutQuerySchema.safeParse(raw);
  if (!parsed.success || !ctx.options.frames?.measureHtml) return null;
  await ctx.waitLifecycle();
  const current = ctx.current;
  if (ctx.closed || !current) return null;
  const key = JSON.stringify([parsed.data.clipId, parsed.data.takeId]);
  const request = new AbortController();
  ctx.layoutRequests.get(key)?.abort();
  ctx.layoutRequests.set(key, request);
  const signal = AbortSignal.any([current.media.signal, ctx.shutdown.signal, request.signal]);
  try {
    return await evaluateHtmlLayout(ctx, current, parsed.data, signal);
  } catch {
    // 作品切换、暂存失效或离屏页不可用时不向渲染进程暴露主机路径。
    return null;
  } finally {
    if (ctx.layoutRequests.get(key) === request) ctx.layoutRequests.delete(key);
  }
}

/** 编译当前作品引用的源码。测量请求与源码读取共用既有受限通道。 */
export async function readCustomScene(
  ctx: WorkbenchHostContext,
  raw: unknown,
): Promise<string | HtmlLayoutResponse | null> {
  if (typeof raw !== 'string') return readHtmlLayout(ctx, raw);
  const scenePath = validateCustomScenePath(IdSchema.parse(raw));
  await ctx.waitLifecycle();
  const editor = ctx.current?.editor;
  if (!editor || ctx.closed) throw new Error('请先打开作品');
  const runtime = findReferencedSceneRuntime(editor.view().work, scenePath);
  if (!runtime) throw new Error('自定义画面未在当前作品中引用：' + scenePath);
  const source = editor.previewSource(scenePath);
  return source === undefined
    ? loadCompiledCustomScene(editor.repo.directory, scenePath, runtime)
    : transpileCustomSceneSource(source, scenePath, runtime);
}

/** 读取当前作品或试看投影中实际引用的自定义画面原始源码文本（保留注释与 TS 类型）。 */
export async function readCustomSceneSource(
  ctx: WorkbenchHostContext,
  raw: unknown,
): Promise<string> {
  const scenePath = validateCustomScenePath(IdSchema.parse(raw));
  await ctx.waitLifecycle();
  const editor = ctx.current?.editor;
  if (!editor || ctx.closed) throw new Error('请先打开作品');
  if (!findReferencedSceneRuntime(editor.view().work, scenePath)) {
    throw new Error('自定义画面未在当前作品中引用：' + scenePath);
  }
  return editor.previewSource(scenePath) ?? loadRawCustomScene(editor.repo.directory, scenePath);
}
