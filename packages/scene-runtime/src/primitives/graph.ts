import type { Box, GraphGeometry, Part, Point } from '../frame-types.js';
import { textEm } from '../geometry.js';
import { latest, matches, type ActionSample } from './actions.js';
import { centeredLabel, panel } from './parts.js';

/** 相邻控制点确定切线，曲线穿过 Dagre 固化的途经点；首尾切线沿节点端口方向。 */
function edgePath(points: Point[]): string {
  const first = points[0];
  if (!first) return '';
  let d = `M${first.x} ${first.y}`;
  for (const [i, a] of points.entries()) {
    const b = points[i + 1];
    if (!b) break;
    const prev = points[i - 1] ?? a,
      next = points[i + 2] ?? b;
    d += ` C${a.x + (b.x - prev.x) / 6} ${a.y + (b.y - prev.y) / 6} ${b.x - (next.x - a.x) / 6} ${b.y - (next.y - a.y) / 6} ${b.x} ${b.y}`;
  }
  return d;
}

export function graphParts(
  graph: GraphGeometry,
  box: Box,
  font: number,
  unit: number,
  samples: ActionSample[],
  surface: string,
): Part[] {
  if (!graph.nodes.length) return [];
  const split = latest(samples, 'decompose')?.progress ?? 0;
  const scale = Math.min(
    (box.width * 0.88) / graph.width,
    (box.height * 0.82) / graph.height,
    font / 16,
  );
  const stretch = 1 + 0.1 * split;
  const x = (v: number) => box.width / 2 + (v - graph.width / 2) * scale * stretch;
  const y = (v: number) => box.height / 2 + (v - graph.height / 2) * scale * stretch;
  const parts: Part[] = [],
    labels: Part[] = [];
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  for (const [i, edge] of graph.edges.entries()) {
    const connects = samples.filter((s) => s.action.kind === 'connect' && matches(s, edge.id, i));
    const progress = connects.length ? (connects.findLast((s) => s.started)?.progress ?? 0) : 1;
    const points = edge.points.map((p, index) => {
      // 解构只拉开节点中心；两个端口相对各自节点的偏移仍使用原来的尺度。
      const nodeId = index === 0 ? edge.from : edge.to;
      if (split && (index === 0 || index === edge.points.length - 1)) {
        const node = nodes.get(nodeId);
        if (node)
          return { x: x(node.x) + (p.x - node.x) * scale, y: y(node.y) + (p.y - node.y) * scale };
      }
      return { x: x(p.x), y: y(p.y) };
    });
    parts.push({
      kind: 'path',
      d: edgePath(points),
      progress,
      strokePx: Math.min(2.2 * unit, 2 * scale),
      ink: 'accent',
      strokeLinecap: 'round',
      arrowEnd: true,
      opacity: progress > 0 ? 0.85 : 0,
    });
    if (edge.label && edge.labelCenter) {
      const labelFont = Math.min(16 * scale, font);
      const width = textEm(edge.label) * labelFont + 14 * scale,
        height = labelFont * 1.5;
      const plate = {
        x: x(edge.labelCenter.x) - width / 2,
        y: y(edge.labelCenter.y) - height / 2,
        width,
        height,
      };
      labels.push(
        panel(plate, 'background', progress, {
          fillHex: surface,
          rx: height / 2,
          stroke: 'foreground',
          strokeOpacity: 0.2 * progress,
          strokeWidth: unit,
        }),
        centeredLabel(edge.label, plate, labelFont, 'foreground', progress),
      );
    }
  }
  parts.push(...labels);
  for (const [i, node] of graph.nodes.entries()) {
    const w = node.width * scale,
      h = node.height * scale;
    const nodeBox = { x: x(node.x) - w / 2, y: y(node.y) - h / 2, width: w, height: h };
    const glow =
      samples.findLast((s) => s.started && s.action.kind === 'highlight' && matches(s, node.id, i))
        ?.progress ?? 0;
    const rx = 12 * unit;
    if (glow) {
      const rim = 4 * unit;
      parts.push(
        panel(
          { x: nodeBox.x - rim, y: nodeBox.y - rim, width: w + 2 * rim, height: h + 2 * rim },
          'accent',
          0.09 * glow,
          { rx: rx + rim },
        ),
      );
    }
    parts.push(
      panel(nodeBox, 'background', 1, {
        fillHex: surface,
        rx,
        stroke: glow ? 'accent' : 'foreground',
        strokeWidth: 1.5 * unit,
        strokeOpacity: 0.26 + 0.74 * glow,
      }),
    );
    if (glow) parts.push(panel(nodeBox, 'accent', 0.14 * glow, { rx }));
    parts.push(centeredLabel(node.label, nodeBox, Math.min(18 * scale, font)));
  }
  return parts;
}
