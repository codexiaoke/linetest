import { tickToFrameFloor } from '@linetest/core';
import type { DirectorFrameInspector } from '../../agent/video-tools/tool-context.js';
import type { TemplateRegistry, TemplateThumbnailSpec } from '../../domains/templates/index.js';
import { coreDomain, unavailableFrames } from '../../infra/ports.js';
import type { WorkbenchHostContext } from '../types.js';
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

/** 只抽取片段中点一帧以避开淡入。源码从内存交给离屏沙箱，绝不借用前景作品目录。 */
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
  if (meta?.source !== 'builtin') return;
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

/** 用户主动刷新才按需串行预热，缓存吞掉单帧失败；没有新图时不再触发二次扫描。 */
export async function warmTemplateThumbnails(ctx: WorkbenchHostContext) {
  const { frames, renderTemplateThumbnail } = ctx.options;
  if (!renderTemplateThumbnail && (!frames || frames === unavailableFrames)) return;
  const { blueprints, components } = ctx.templates.snapshot();
  const entries = [...blueprints, ...components.filter((meta) => meta.runtime === 'html')];
  let changed = false;
  for (const meta of entries) {
    if (ctx.shutdown.signal.aborted) return;
    if (meta.source !== 'builtin' || meta.thumbnailDataUrl) continue;
    const spec = ctx.templates.thumbnailSpec(meta);
    if (await ctx.templateThumbnails.getOrRender(spec)) changed = true;
  }
  if (changed && !ctx.shutdown.signal.aborted) await ctx.refreshTemplates();
}
