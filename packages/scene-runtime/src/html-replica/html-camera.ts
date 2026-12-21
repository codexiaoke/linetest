import type { Box, Point } from '../core/frame-types.js';
import { cameraTilt } from '../motion/camera-curves.js';
import type { CameraTilt } from '../motion/types.js';

type Size = Pick<Box, 'width' | 'height'>;

/** 镜头和排版审计共用量化后的输出像素。仅倾斜时计算平面投影。 */
export function cameraView(
  size: Size,
  focus: { centerX: number; centerY: number; scale: number; tilt?: CameraTilt | undefined },
) {
  const scale = Math.max(1, Math.round(focus.scale * 2000) / 2000);
  const dx = Math.round(size.width * (0.5 - focus.centerX * scale) * 16) / 16;
  const dy = Math.round(size.height * (0.5 - focus.centerY * scale) * 16) / 16;
  const { tilt } = cameraTilt(focus.tilt ?? {});
  const plane = tilt && tiltPlane(tilt, 1.25 * Math.max(size.width, size.height));
  return { size, dx, dy, scale, plane };
}

/** 已固化的镜头参数，正向投影和反算光标必须取自同一个画幅。 */
export type ViewTransform = ReturnType<typeof cameraView>;

// CSS 从右到左依次绕 Y、X、Z 轴旋转。只需旋转矩阵的前两列，界面上的点深度均从 0 开始。
function tiltPlane(angles: Required<CameraTilt>, distance: number) {
  const rad = Math.PI / 180;
  const { pitch, yaw, roll } = angles;
  const sx = Math.sin(pitch * rad),
    cx = Math.cos(pitch * rad);
  const sy = Math.sin(yaw * rad),
    cy = Math.cos(yaw * rad);
  const sz = Math.sin(roll * rad),
    cz = Math.cos(roll * rad);
  return {
    angles,
    distance,
    xx: cz * cy - sz * sx * sy,
    xy: -sz * cx,
    yx: sz * cy + cz * sx * sy,
    yy: cz * cx,
    wx: (cx * sy) / distance,
    wy: -sx / distance,
  };
}

/** 未传镜头时生成单位变换的测量树。zoom 会同时放大原点、透视距离和位移，三者都要换回局部像素。 */
export function cameraStyle(view?: ViewTransform) {
  const { dx, dy, scale, plane } = view ?? { dx: 0, dy: 0, scale: 1 };
  if (!view || !plane)
    return `width:100%;height:100%;transform-origin:0 0;transform:translate(${dx}px,${dy}px) scale(${scale})`;
  const { width, height } = view.size;
  const { pitch, yaw, roll } = plane.angles;
  // 显式保留未推近的排版尺寸，避免 zoom 缩窄百分比容器、改变换行与锚点。
  return (
    `width:${width}px;height:${height}px;zoom:${scale};` +
    `transform-origin:${width / (2 * scale)}px ${height / (2 * scale)}px;` +
    `transform:perspective(${plane.distance / scale}px) rotateZ(${roll}deg) rotateX(${pitch}deg) rotateY(${yaw}deg) translate(${dx / scale}px,${dy / scale}px)`
  );
}

/** 先推近至画面中心，再绕中心投影。视点背后的远端角点按近裁面处理，避免投回画面。 */
export function screenPoint(view: ViewTransform, point: Point): Point {
  const { dx, dy, scale, size, plane } = view;
  const left = dx + point.x * scale,
    top = dy + point.y * scale;
  if (!plane) return { x: left, y: top };
  const x = left - size.width / 2,
    y = top - size.height / 2;
  const w = Math.max(1e-6, 1 + plane.wx * x + plane.wy * y);
  return {
    x: size.width / 2 + (plane.xx * x + plane.xy * y) / w,
    y: size.height / 2 + (plane.yx * x + plane.yy * y) / w,
  };
}

/** 对当前镜头反解平面上的局部点，使到达后的光标不被后续旋转带走。 */
export function localPoint(view: ViewTransform, point: Point): Point {
  const { dx, dy, scale, size, plane } = view;
  if (!plane) return { x: (point.x - dx) / scale, y: (point.y - dy) / scale };
  const x = point.x - size.width / 2,
    y = point.y - size.height / 2;
  const a = plane.xx - x * plane.wx,
    b = plane.xy - x * plane.wy;
  const c = plane.yx - y * plane.wx,
    d = plane.yy - y * plane.wy;
  const det = a * d - b * c;
  return {
    x: ((d * x - b * y) / det + size.width / 2 - dx) / scale,
    y: ((a * y - c * x) / det + size.height / 2 - dy) / scale,
  };
}

/** 透视下行框不再平行于屏幕，取四角的外接矩形做出画和字幕检查。 */
export function screenBox(view: ViewTransform, box: Box): Box {
  const { x, y, width, height } = box;
  if (!view.plane)
    return {
      ...screenPoint(view, box),
      width: width * view.scale,
      height: height * view.scale,
    };
  const points = [
    box,
    { x: x + width, y },
    { x, y: y + height },
    { x: x + width, y: y + height },
  ].map((p) => screenPoint(view, p));
  const xs = points.map((p) => p.x),
    ys = points.map((p) => p.y);
  const left = Math.min(...xs),
    top = Math.min(...ys);
  return { x: left, y: top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}
