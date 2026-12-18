import type { EvaluatedFrame } from '@linetest/scene-runtime';

function transitioning(layer: EvaluatedFrame['layers'][number]) {
  return (
    layer.transitionId ||
    layer.transitionBlur ||
    layer.wipeRect ||
    layer.transitionScale !== 1 ||
    layer.wipe !== 1
  );
}

function unmodified(layer: EvaluatedFrame['layers'][number]) {
  return (
    layer.kind === 'media' &&
    layer.trackKind === 'main' &&
    layer.blendMode === 'normal' &&
    layer.opacity === 1 &&
    !layer.rotationDegrees &&
    !layer.offsetX &&
    !layer.offsetY &&
    !transitioning(layer) &&
    !layer.effects.length &&
    !layer.elements.length &&
    !layer.inlineMedia?.length &&
    !layer.surface
  );
}

/** 只有单层、无遮挡、无裁剪且覆盖整个视口的媒体才可以直接提交解码位图。
 * 实际解码后还需核对源宽高比，其他帧一律交给完整的沙箱合成管线。 */
export function plainVideoRatio(frame: EvaluatedFrame | undefined): number {
  if (!frame || frame.layers.length !== 1 || frame.dipOverlays?.length) return 0;
  const layer = frame.layers[0];
  if (!layer?.media || !unmodified(layer)) return 0;
  const { widthPx, heightPx } = frame.viewport;
  const { crop, imageBox, visibleBox } = layer.media;
  if (crop.x || crop.y || crop.width !== 1 || crop.height !== 1) return 0;
  const full = [imageBox, visibleBox].every(
    (box) => box.x === 0 && box.y === 0 && box.width === widthPx && box.height === heightPx,
  );
  return full ? widthPx / heightPx : 0;
}
