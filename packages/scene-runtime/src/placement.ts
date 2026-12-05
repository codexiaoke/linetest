import type { Box, FrameEffect, FrameLayer, Point } from './frame-types.js';
import { center } from './geometry.js';

export function rotateAround(p: Point, c: Point, degrees: number): Point {
  if (!degrees) return p;
  const r = (degrees * Math.PI) / 180,
    dx = p.x - c.x,
    dy = p.y - c.y;
  return {
    x: c.x + dx * Math.cos(r) - dy * Math.sin(r),
    y: c.y + dx * Math.sin(r) + dy * Math.cos(r),
  };
}
/** 按特效栈顺序合并等比缩放，得到图层旋转前的像素坐标映射。 */
export function camera(effects: readonly FrameEffect[]) {
  let scale = 1,
    x = 0,
    y = 0;
  for (const effect of effects) {
    if (effect.kind !== 'zoom') continue;
    x = effect.scale * x + (1 - effect.scale) * effect.center.x;
    y = effect.scale * y + (1 - effect.scale) * effect.center.y;
    scale *= effect.scale;
  }
  return { scale, x, y };
}
export function cameraBox(b: Box, effects: readonly FrameEffect[]): Box {
  const { scale, x, y } = camera(effects);
  return {
    x: b.x * scale + x,
    y: b.y * scale + y,
    width: b.width * scale,
    height: b.height * scale,
  };
}
export function toStage(p: Point, l: FrameLayer): Point {
  const cam = camera(l.effects);
  const rotated = rotateAround(
    { x: p.x * cam.scale + cam.x, y: p.y * cam.scale + cam.y },
    center(l.box),
    l.rotationDegrees,
  );
  return { x: rotated.x + l.offsetX, y: rotated.y };
}
function around(c: Point, width: number, height: number): Box {
  return { x: c.x - width / 2, y: c.y - height / 2, width, height };
}
export function stageBox(b: Box, l: FrameLayer): Box {
  const scale = camera(l.effects).scale;
  return around(toStage(center(b), l), b.width * scale, b.height * scale);
}
export function fromStageBox(b: Box, l: FrameLayer): Box {
  const c = center(b);
  const raw = rotateAround({ x: c.x - l.offsetX, y: c.y }, center(l.box), -l.rotationDegrees);
  const cam = camera(l.effects);
  return around(
    { x: (raw.x - cam.x) / cam.scale, y: (raw.y - cam.y) / cam.scale },
    b.width / cam.scale,
    b.height / cam.scale,
  );
}
