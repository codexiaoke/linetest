import type {
  AssetRecord,
  Clip,
  MediaPayload,
  PortraitReflowWarning,
  Track,
  Transform,
  WorkCommand,
  WorkDocument,
} from '@linetest/contracts';

const PORTRAIT_RATIO = 9 / 16;
// 与成片竖屏安全区一致。主画轨铺底时保持满幅，前景图层受此范围约束。
const SAFE = { x: 0.06, y: 0.06, width: 0.82, height: 0.74 };
const BASE: Transform = {
  x: 0,
  y: 0,
  width: 1,
  height: 1,
  rotationDegrees: 0,
  opacity: 1,
  blendMode: 'normal',
  fit: 'contain',
};

/** 媒体尺寸是可选探测数据。没有探测结果时沿用现有媒体求值的作品画幅回退。 */
export interface PortraitReflowOptions {
  clipIds?: readonly string[];
  defaultFit?: Transform['fit'];
  mediaSizes?: ReadonlyMap<string, { widthPx: number; heightPx: number }>;
}

interface ReflowContext {
  work: WorkDocument;
  options: PortraitReflowOptions;
  assets: ReadonlyMap<string, AssetRecord>;
  commands: WorkCommand[];
  warnings: PortraitReflowWarning[];
}

function clampCenter(center: number, origin: number, space: number, size: number) {
  return Math.min(origin + space - size / 2, Math.max(origin + size / 2, center));
}

/** 在实际像素比例下计算旋转后的边界，再等比例缩小和平移。 */
function fitOverlay(transform: Transform) {
  const angle = ((transform.rotationDegrees % 360) * Math.PI) / 180;
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  const rotatedWidth = transform.width * cos + (transform.height * sin) / PORTRAIT_RATIO;
  const rotatedHeight = transform.height * cos + transform.width * sin * PORTRAIT_RATIO;
  const scale = Math.min(1, SAFE.width / rotatedWidth, SAFE.height / rotatedHeight);
  const width = transform.width * scale;
  const height = transform.height * scale;
  const cx = transform.x + transform.width / 2;
  const cy = transform.y + transform.height / 2;
  const x = clampCenter(cx, SAFE.x, SAFE.width, rotatedWidth * scale) - width / 2;
  const y = clampCenter(cy, SAFE.y, SAFE.height, rotatedHeight * scale) - height / 2;
  const overflow =
    scale < 1 - 1e-7 || Math.abs(x - transform.x) > 1e-7 || Math.abs(y - transform.y) > 1e-7;
  return {
    transform: overflow ? { ...transform, x, y, width, height } : transform,
    overflow,
    scale,
  };
}

type AspectTransformOverride = Clip['aspectOverrides']['9:16'];

function resolvePortraitBase(clip: Clip): Transform {
  const authored = clip.aspectOverrides['9:16'];
  const base = clip.transform ?? BASE;
  if (!authored) return base;
  const merged: Transform = {
    x: authored.x ?? base.x,
    y: authored.y ?? base.y,
    width: authored.width ?? base.width,
    height: authored.height ?? base.height,
    rotationDegrees: authored.rotationDegrees ?? base.rotationDegrees,
    opacity: authored.opacity ?? base.opacity,
    blendMode: authored.blendMode ?? base.blendMode,
    fit: authored.fit ?? base.fit,
  };
  const crop = authored.crop ?? base.crop;
  if (crop !== undefined) merged.crop = crop;
  return merged;
}

function isFullFramePlacement(base: Transform, trackKind: Track['kind']): boolean {
  return (
    base.x === 0 &&
    base.y === 0 &&
    base.width === 1 &&
    base.height === 1 &&
    base.rotationDegrees % 360 === 0 &&
    trackKind !== 'overlay'
  );
}

function mediaAspectRatio(
  assetId: string,
  work: WorkDocument,
  mediaSizes: PortraitReflowOptions['mediaSizes'],
): number {
  const source = mediaSizes?.get(assetId);
  if (source && source.widthPx > 0 && source.heightPx > 0) return source.widthPx / source.heightPx;
  return work.aspectRatio === '16:9' ? 16 / 9 : PORTRAIT_RATIO;
}

function resolveMediaFit(
  ctx: ReflowContext,
  placement: { base: Transform; authored: AspectTransformOverride },
  sourceRatio: number,
  targetRatio: number,
): Transform['fit'] {
  if (ctx.options.defaultFit) return ctx.options.defaultFit;
  if (placement.authored?.fit) return placement.authored.fit;
  return sourceRatio > targetRatio * 1.02 ? 'blur_background' : placement.base.fit;
}

function reflowMediaClip(
  ctx: ReflowContext,
  clip: Clip,
  payload: MediaPayload,
  placement: { base: Transform; next: Transform; authored: AspectTransformOverride },
): void {
  const assetKind = ctx.assets.get(payload.assetId)?.kind;
  if (assetKind === 'audio' || assetKind === 'font') return;
  const ratio = mediaAspectRatio(payload.assetId, ctx.work, ctx.options.mediaSizes);
  const crop = placement.next.crop;
  const sourceRatio = (ratio * (crop?.width ?? 1)) / (crop?.height ?? 1);
  const targetRatio = (PORTRAIT_RATIO * placement.next.width) / placement.next.height;
  const fit = resolveMediaFit(ctx, placement, sourceRatio, targetRatio);
  if (fit === 'cover' && Math.abs(sourceRatio / targetRatio - 1) > 0.02) {
    ctx.warnings.push({
      clipId: clip.id,
      reason: 'cropped_media',
      message: '铺满竖屏时会裁掉部分素材，请核对主体',
    });
  }
  if (fit !== 'cover' && sourceRatio > targetRatio * 1.5) {
    ctx.warnings.push({
      clipId: clip.id,
      reason: 'small_text',
      message: '宽幅素材完整显示后高度较小，请核对录屏或插图中的文字',
    });
  }
  ctx.commands.push({
    type: 'set_transform',
    clipId: clip.id,
    aspectRatio: '9:16',
    transform: { ...placement.next, fit },
  });
}

function reflowSceneClip(
  ctx: ReflowContext,
  clip: Clip,
  payload: Clip['takes'][number]['payload'] | undefined,
  layout: { next: Transform; scale: number; fullFrame: boolean; authored: AspectTransformOverride },
): void {
  const objects = payload?.kind === 'primitive_scene' ? payload.objects.length : 0;
  if (layout.scale < 0.75 || layout.next.width < 0.5 || objects > 4) {
    ctx.warnings.push({
      clipId: clip.id,
      reason: 'small_text',
      message: '竖屏可用空间较小，请核对文字和数字的字号',
    });
  }
  if (!layout.fullFrame || layout.authored) {
    ctx.commands.push({
      type: 'set_transform',
      clipId: clip.id,
      aspectRatio: '9:16',
      transform: layout.next,
    });
  }
}

function reflowClip(ctx: ReflowContext, clip: Clip, trackKind: Track['kind']): void {
  const payload = clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
  if (payload?.kind === 'media' && payload.stream === 'audio') return;
  if (clip.locks.locked || clip.locks.elementIds.length) {
    ctx.warnings.push({
      clipId: clip.id,
      reason: 'manual_check',
      message: '片段含定稿内容，请手动核对竖屏布局',
    });
    return;
  }
  const authored = clip.aspectOverrides['9:16'];
  const base = resolvePortraitBase(clip);
  const fullFrame = isFullFramePlacement(base, trackKind);
  const placement = fullFrame ? { transform: base, overflow: false, scale: 1 } : fitOverlay(base);
  const next = placement.transform;
  if (placement.overflow) {
    ctx.warnings.push({
      clipId: clip.id,
      reason: 'overflow',
      message: '原摆放超出竖屏安全区，已移入安全区',
    });
  }
  if (payload?.kind === 'media') {
    reflowMediaClip(ctx, clip, payload, { base, next, authored });
    return;
  }
  reflowSceneClip(ctx, clip, payload, { next, scale: placement.scale, fullFrame, authored });
}

/** 生成竖版编辑命令和复核提醒，保留基础横版摆放、裁剪和混合参数。 */
export function planPortraitReflow(
  work: WorkDocument,
  options: PortraitReflowOptions = {},
): { commands: WorkCommand[]; warnings: PortraitReflowWarning[] } {
  const selected = options.clipIds && new Set(options.clipIds);
  const ctx: ReflowContext = {
    work,
    options,
    assets: new Map(work.assets.map((asset) => [asset.id, asset])),
    commands: [],
    warnings: [],
  };
  for (const { kind, clips } of work.tracks) {
    if (kind === 'audio') continue;
    for (const clip of clips) {
      if (selected && !selected.has(clip.id)) continue;
      reflowClip(ctx, clip, kind);
    }
  }
  return { commands: ctx.commands, warnings: ctx.warnings };
}
