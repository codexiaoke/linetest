import type {
  PortraitReflowWarning,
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

/** 生成竖版编辑命令和复核提醒，保留基础横版摆放、裁剪和混合参数。 */
export function planPortraitReflow(
  work: WorkDocument,
  options: PortraitReflowOptions = {},
): { commands: WorkCommand[]; warnings: PortraitReflowWarning[] } {
  const selected = options.clipIds && new Set(options.clipIds);
  const assets = new Map(work.assets.map((asset) => [asset.id, asset]));
  const commands: WorkCommand[] = [];
  const warnings: PortraitReflowWarning[] = [];
  for (const { kind, clips } of work.tracks) {
    if (kind === 'audio') continue;
    for (const clip of clips) {
      if (selected && !selected.has(clip.id)) continue;
      const payload = clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
      if (payload?.kind === 'media' && payload.stream === 'audio') continue;
      const warn = (reason: PortraitReflowWarning['reason'], message: string) =>
        warnings.push({ clipId: clip.id, reason, message });
      if (clip.locks.locked || clip.locks.elementIds.length) {
        warn('manual_check', '片段含定稿内容，请手动核对竖屏布局');
        continue;
      }
      const authored = clip.aspectOverrides['9:16'];
      const foundation = clip.transform ?? BASE;
      const base: Transform = {
        x: authored?.x ?? foundation.x,
        y: authored?.y ?? foundation.y,
        width: authored?.width ?? foundation.width,
        height: authored?.height ?? foundation.height,
        rotationDegrees: authored?.rotationDegrees ?? foundation.rotationDegrees,
        opacity: authored?.opacity ?? foundation.opacity,
        blendMode: authored?.blendMode ?? foundation.blendMode,
        fit: authored?.fit ?? foundation.fit,
        crop: authored?.crop ?? foundation.crop,
      };
      const fullFrame =
        base.x === 0 &&
        base.y === 0 &&
        base.width === 1 &&
        base.height === 1 &&
        base.rotationDegrees % 360 === 0 &&
        kind !== 'overlay';
      const placement = fullFrame
        ? { transform: base, overflow: false, scale: 1 }
        : fitOverlay(base);
      const next = placement.transform;
      if (placement.overflow) warn('overflow', '原摆放超出竖屏安全区，已移入安全区');
      if (payload?.kind === 'media') {
        const kind = assets.get(payload.assetId)?.kind;
        if (kind === 'audio' || kind === 'font') continue;
        const source = options.mediaSizes?.get(payload.assetId);
        const ratio =
          source && source.widthPx > 0 && source.heightPx > 0
            ? source.widthPx / source.heightPx
            : work.aspectRatio === '16:9'
              ? 16 / 9
              : PORTRAIT_RATIO;
        const crop = next.crop;
        const sourceRatio = (ratio * (crop?.width ?? 1)) / (crop?.height ?? 1);
        const targetRatio = (PORTRAIT_RATIO * next.width) / next.height;
        const fit =
          options.defaultFit ??
          authored?.fit ??
          (sourceRatio > targetRatio * 1.02 ? 'blur_background' : base.fit);
        if (fit === 'cover' && Math.abs(sourceRatio / targetRatio - 1) > 0.02)
          warn('cropped_media', '铺满竖屏时会裁掉部分素材，请核对主体');
        if (fit !== 'cover' && sourceRatio > targetRatio * 1.5)
          warn('small_text', '宽幅素材完整显示后高度较小，请核对录屏或插图中的文字');
        commands.push({
          type: 'set_transform',
          clipId: clip.id,
          aspectRatio: '9:16',
          transform: { ...next, fit },
        });
      } else {
        const objects = payload?.kind === 'primitive_scene' ? payload.objects.length : 0;
        if (placement.scale < 0.75 || next.width < 0.5 || objects > 4)
          warn('small_text', '竖屏可用空间较小，请核对文字和数字的字号');
        if (!fullFrame || authored)
          commands.push({
            type: 'set_transform',
            clipId: clip.id,
            aspectRatio: '9:16',
            transform: next,
          });
      }
    }
  }
  return { commands, warnings };
}
