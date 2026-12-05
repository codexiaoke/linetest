import type { Box, CodeStep, CodeToken, GraphGeometry, Part } from '../frame-types.js';
import { clamp, mix } from '../math-sampling.js';
import { latest, matches, type ActionSample } from './actions.js';
import { panel, textPart } from './parts.js';

export function codeParts(
  steps: readonly CodeStep[],
  position: number,
  font: number,
  pad: number,
): Part[] {
  const index = Math.floor(position),
    p = position - index;
  const from = steps[index],
    to = steps[index + 1];
  if (!from) return [];
  function draw(token: CodeToken, column: number, row: number, opacity: number) {
    return {
      ...textPart(
        token.text,
        pad + font * column,
        pad + font * row * 1.3,
        font,
        token.accent ? 'accent' : 'foreground',
        opacity,
      ),
      key: token.key,
    };
  }
  if (!p || !to) return from.tokens.map((t) => draw(t, t.columnEm, t.row, 1));
  const pairs = new Map(to.pairs.map((pair) => [pair.from, pair.to]));
  const used = new Set(pairs.values());
  const parts = from.tokens.map((t, i) => {
    const j = pairs.get(i),
      next = j === undefined ? undefined : to.tokens[j];
    if (!next) return draw(t, t.columnEm, t.row, 1 - p);
    return draw(p < 0.5 ? t : next, mix(t.columnEm, next.columnEm, p), mix(t.row, next.row, p), 1);
  });
  return [
    ...parts,
    ...to.tokens.flatMap((t, i) => (used.has(i) ? [] : [draw(t, t.columnEm, t.row, p)])),
  ];
}

export function graphParts(
  graph: GraphGeometry,
  box: Box,
  font: number,
  samples: ActionSample[],
): Part[] {
  if (!graph.nodes.length) return [];
  const split = latest(samples, 'decompose')?.progress ?? 0;
  const scale = Math.min(
    (box.width * 0.88) / (graph.width || 1),
    (box.height * 0.82) / (graph.height || 1),
  );
  const stretch = 1 + 0.1 * split;
  const x = (v: number) => box.width / 2 + (v - graph.width / 2) * scale * stretch;
  const y = (v: number) => box.height / 2 + (v - graph.height / 2) * scale * stretch;
  const parts: Part[] = [];
  for (const [i, edge] of graph.edges.entries()) {
    const connects = samples.filter((s) => s.action.kind === 'connect' && matches(s, edge.id, i));
    const progress = connects.length ? (connects.findLast((s) => s.started)?.progress ?? 0) : 1;
    const d = edge.points.map((p, index) => (index ? 'L' : 'M') + x(p.x) + ' ' + y(p.y)).join(' ');
    parts.push({
      kind: 'path',
      d,
      progress,
      strokePx: Math.max(1, scale * 2),
      ink: 'accent',
      opacity: progress > 0 ? 1 : 0,
    });
    const mid = edge.points[Math.floor(edge.points.length / 2)];
    if (edge.label && mid)
      parts.push(
        textPart(edge.label, x(mid.x), y(mid.y) - font, font * 0.82, 'foreground', progress),
      );
  }
  for (const [i, node] of graph.nodes.entries()) {
    const w = node.width * scale,
      h = node.height * scale;
    const nodeBox = { x: x(node.x) - w / 2, y: y(node.y) - h / 2, width: w, height: h };
    const glow =
      samples.findLast((s) => s.started && s.action.kind === 'highlight' && matches(s, node.id, i))
        ?.progress ?? 0;
    parts.push(panel(nodeBox, 'accent', 0.15 + 0.6 * glow));
    const fontPx = Math.min(18 * scale, font);
    parts.push(
      textPart(
        node.label,
        nodeBox.x + clamp(10 * scale, 0, w / 4),
        nodeBox.y + (h - fontPx * 1.25) / 2,
        fontPx,
        'foreground',
        1,
        nodeBox,
      ),
    );
  }
  return parts;
}
