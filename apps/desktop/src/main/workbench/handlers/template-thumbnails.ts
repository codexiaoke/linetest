import { tickToFrameFloor } from '@linetest/core';
import type { DirectorFrameInspector } from '../../agent/video-tools/tool-context.js';
import type { TemplateRegistry, TemplateThumbnailSpec } from '../../domains/templates/index.js';
import { coreDomain, unavailableFrames } from '../../infra/ports.js';
import type { WorkbenchHostContext } from '../types.js';
import { workRunning } from '../work-runtime-pool.js';
import { componentClip } from './template-components.js';

/** 桌面抽检通常返回 JPEG，缩小后统一编码为缓存接受的 PNG。 */
async function thumbnailPng(image: { mimeType: string; data: string }) {
  const bytes = Buffer.from(image.data, 'base64');
  if (image.mimeType === 'image/png' && bytes.length <= 256 * 1024) return bytes;
  const { nativeImage } = await import('electron');
  const bitmap = nativeImage.createFromBuffer(bytes);
  if (bitmap.isEmpty()) return;
  const { width, height } = bitmap.getSize();
  return bitmap.resize(width >= height ? { width: 320 } : { height: 320 }).toPNG();
}

/** 只抽取片段中点一帧以避开淡入。支持内置与个人画件，源码从内存交给离屏沙箱。 */
export async function renderTemplateFrame(
  templates: TemplateRegistry,
  frames: DirectorFrameInspector,
  spec: TemplateThumbnailSpec,
  signal: AbortSignal,
) {
  const blueprint = templates.resolveBlueprint(spec.templateId);
  const id =
    blueprint?.beats[0]?.componentId ?? blueprint?.recommendedComponentIds[0] ?? spec.templateId;
  const meta = templates.resolveComponent(id);
  if (!meta) return;
  const component = templates.materializeComponent({ templateId: id });
  const { clip, path } = componentClip(meta, component, 0);
  const work = coreDomain.create(meta.name, spec.aspectRatio);
  if (spec.styleKitId) {
    const kit = templates.resolveStyleKit(spec.styleKitId);
    if (!kit) return;
    work.visualTheme = kit.visualTheme;
  }
  const kind = component.opaqueBackdrop ? 'main' : 'overlay';
  const track = work.tracks.find((t) => t.kind === kind);
  if (!track) return;
  track.clips.push(clip);
  const frameIndex = tickToFrameFloor(Math.floor(component.durationTicks / 2), work.fps);
  const result = await frames.inspect(
    work,
    { frameIndices: [frameIndex], aspectRatio: spec.aspectRatio },
    signal,
    undefined,
    new Map([[path, component.source]]),
  );
  const image = result.frames[0]?.image;
  if (image && !signal.aborted) return thumbnailPng(image);
}

/** 关闭时唤醒正在退避的预热任务，正常超时也要移除监听器，避免随缩略图数量累积。 */
function yieldToForeground(signal: AbortSignal, ms: number) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });
}

/** 按需串行预热全部活跃画件（含 HTML、Canvas/Three、个人画件）与配方首帧。 */
export async function warmTemplateThumbnails(ctx: WorkbenchHostContext) {
  const { frames, renderTemplateThumbnail } = ctx.options;
  const { signal } = ctx.shutdown;
  if (!renderTemplateThumbnail && (!frames || frames === unavailableFrames)) return;
  const { blueprints, components } = ctx.templates.snapshot();
  const activeComponents = components.filter((meta) => meta.catalogTier !== 'legacy');
  const entries = [...blueprints, ...activeComponents];
  let changed = false;
  for (const meta of entries) {
    if (meta.thumbnailDataUrl) continue;
    while (!signal.aborted && ctx.current && workRunning(ctx.current)) {
      await yieldToForeground(signal, 200);
    }
    if (signal.aborted) return;
    const spec = ctx.templates.thumbnailSpec(meta);
    if (await ctx.templateThumbnails.getOrRender(spec)) changed = true;
    if (signal.aborted) return;
    await yieldToForeground(signal, 16);
  }
  if (changed && !signal.aborted) await ctx.refreshTemplates();
}
