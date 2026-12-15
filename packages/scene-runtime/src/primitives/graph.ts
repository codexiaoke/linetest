import type { Box, GraphGeometry, Part, Point } from '../core/frame-types.js';
import { textEm } from '../core/geometry.js';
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
    const prev = points[i - 1] ?? a;
    const next = points[i + 2] ?? b;
    d += ` C${a.x + (b.x - prev.x) / 6} ${a.y + (b.y - prev.y) / 6} ${b.x - (next.x - a.x) / 6} ${b.y - (next.y - a.y) / 6} ${b.x} ${b.y}`;
  }
  return d;
}

interface GraphContext {
  readonly box: Box;
  readonly font: number;
  readonly unit: number;
  readonly samples: ActionSample[];
  readonly surface: string;
}

interface GraphProjection {
  readonly scale: number;
  readonly split: number;
  readonly x: (v: number) => number;
  readonly y: (v: number) => number;
  readonly nodes: ReadonlyMap<string, GraphGeometry['nodes'][number]>;
}

function buildEdgeParts(
  graph: GraphGeometry,
  ctx: GraphContext,
  proj: GraphProjection,
): { readonly paths: Part[]; readonly labels: Part[] } {
  const paths: Part[] = [];
  const labels: Part[] = [];
  for (const [i, edge] of graph.edges.entries()) {
    const connects = ctx.samples.filter(
      (s) => s.action.kind === 'connect' && matches(s, { id: edge.id, index: i }),
    );
    const progress = connects.length ? (connects.findLast((s) => s.started)?.progress ?? 0) : 1;
    const points = edge.points.map((p, index) => {
      // 解构只拉开节点中心；两个端口相对各自节点的偏移仍使用原来的尺度。
      const nodeId = index === 0 ? edge.from : edge.to;
      if (proj.split && (index === 0 || index === edge.points.length - 1)) {
        const node = proj.nodes.get(nodeId);
        if (node) {
          return {
            x: proj.x(node.x) + (p.x - node.x) * proj.scale,
            y: proj.y(node.y) + (p.y - node.y) * proj.scale,
          };
        }
      }
      return { x: proj.x(p.x), y: proj.y(p.y) };
    });
    // 提高连线线宽与亮度并叠加柔和光晕底层，确保暗色与浅色主题下流向箭头均清晰可辨。
    const edgePathData = edgePath(points);
    const strokePx = Math.max(3.4 * ctx.unit, Math.min(4.8 * ctx.unit, 3.6 * proj.scale));
    paths.push(
      {
        kind: 'path',
        d: edgePathData,
        progress,
        strokePx: strokePx * 2.1,
        ink: 'accent',
        strokeLinecap: 'round',
        arrowEnd: false,
        opacity: progress > 0 ? 0.24 : 0,
      },
      {
        kind: 'path',
        d: edgePathData,
        progress,
        strokePx,
        ink: 'accent',
        strokeLinecap: 'round',
        arrowEnd: true,
        opacity: progress > 0 ? 1 : 0,
      },
    );
    if (edge.label && edge.labelCenter) {
      const labelFont = Math.min(16 * proj.scale, ctx.font);
      const width = textEm(edge.label) * labelFont + 14 * proj.scale;
      const height = labelFont * 1.5;
      const plate = {
        x: proj.x(edge.labelCenter.x) - width / 2,
        y: proj.y(edge.labelCenter.y) - height / 2,
        width,
        height,
      };
      labels.push(
        panel(plate, 'background', progress, {
          fillHex: ctx.surface,
          rx: height / 2,
          stroke: 'foreground',
          strokeOpacity: 0.36 * progress,
          strokeWidth: 1.2 * ctx.unit,
        }),
        centeredLabel(edge.label, plate, labelFont, { opacity: progress }),
      );
    }
  }
  return { paths, labels };
}

function buildNodeParts(graph: GraphGeometry, ctx: GraphContext, proj: GraphProjection): Part[] {
  const parts: Part[] = [];
  for (const [i, node] of graph.nodes.entries()) {
    const w = node.width * proj.scale;
    const h = node.height * proj.scale;
    const nodeBox = { x: proj.x(node.x) - w / 2, y: proj.y(node.y) - h / 2, width: w, height: h };
    const glow =
      ctx.samples.findLast(
        (s) => s.started && s.action.kind === 'highlight' && matches(s, { id: node.id, index: i }),
      )?.progress ?? 0;
    const rx = 12 * ctx.unit;
    if (glow) {
      const rim = 4 * ctx.unit;
      parts.push(
        panel(
          { x: nodeBox.x - rim, y: nodeBox.y - rim, width: w + 2 * rim, height: h + 2 * rim },
          'accent',
          0.12 * glow,
          { rx: rx + rim },
        ),
      );
    }
    parts.push(
      panel(nodeBox, 'background', 1, {
        fillHex: ctx.surface,
        rx,
        stroke: glow ? 'accent' : 'foreground',
        strokeWidth: 2 * ctx.unit,
        strokeOpacity: 0.42 + 0.58 * glow,
      }),
    );
    if (glow) parts.push(panel(nodeBox, 'accent', 0.14 * glow, { rx }));
    parts.push(centeredLabel(node.label, nodeBox, Math.min(18 * proj.scale, ctx.font)));
  }
  return parts;
}

export function graphParts(graph: GraphGeometry, ctx: GraphContext): Part[] {
  if (!graph.nodes.length) return [];
  const split = latest(ctx.samples, 'decompose')?.progress ?? 0;
  const scale = Math.min(
    (ctx.box.width * 0.88) / graph.width,
    (ctx.box.height * 0.82) / graph.height,
    ctx.font / 16,
  );
  const stretch = 1 + 0.1 * split;
  const proj: GraphProjection = {
    scale,
    split,
    x: (v: number) => ctx.box.width / 2 + (v - graph.width / 2) * scale * stretch,
    y: (v: number) => ctx.box.height / 2 + (v - graph.height / 2) * scale * stretch,
    nodes: new Map(graph.nodes.map((n) => [n.id, n])),
  };
  const { paths, labels } = buildEdgeParts(graph, ctx, proj);
  return [...paths, ...labels, ...buildNodeParts(graph, ctx, proj)];
}
