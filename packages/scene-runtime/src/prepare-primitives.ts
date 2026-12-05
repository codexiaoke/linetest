import { Graph, layout, type GraphLabel, type NodeLabel, type EdgeLabel } from '@dagrejs/dagre';
import { codeToKeyedTokens, type KeyedTokensInfo } from '@shikijs/magic-move/core';
import katex from 'katex';
import rough from 'roughjs/bundled/rough.cjs.js';
import { getStroke } from 'perfect-freehand';
import { bundledLanguages, getSingletonHighlighter, type BundledLanguage } from 'shiki';
import type { EffectSpec, WorkVisualTheme } from '@linetest/contracts';
import type {
  CodeStep,
  CodeToken,
  GraphGeometry,
  Point,
  PreparedObject,
  SceneObject,
} from './frame-types.js';
import { textEm } from './geometry.js';
import { hashStableSeed } from './math-sampling.js';

function isBundled(lang: string): lang is BundledLanguage {
  return Object.hasOwn(bundledLanguages, lang);
}
function positionTokens(info: KeyedTokensInfo): CodeToken[] {
  let row = 0,
    columnEm = 0;
  const positioned: CodeToken[] = [];
  for (const token of info.tokens) {
    if (token.content === '\n') {
      row++;
      columnEm = 0;
      continue;
    }
    positioned.push({
      key: token.key,
      text: token.content,
      row,
      columnEm,
      accent: !!token.color && token.color.toLowerCase() !== info.fg?.toLowerCase(),
    });
    columnEm += textEm(token.content);
  }
  return positioned;
}
/** 相同前后缀先继承键，中段按同文 Token 的出现次序一对一消费。
 * 移动的标识符也能找回旧键；匹配只取决于两步分词，不使用挂钟超时。
 */
function inheritTokenKeys(previous: KeyedTokensInfo, current: KeyedTokensInfo): void {
  const from = previous.tokens,
    to = current.tokens;
  let head = 0,
    oldEnd = from.length,
    newEnd = to.length;
  function match(oldIndex: number, newIndex: number) {
    const old = from[oldIndex],
      next = to[newIndex];
    if (!old || !next || old.content !== next.content) return false;
    next.key = old.key;
    return true;
  }
  while (match(head, head)) head++;
  while (oldEnd > head && newEnd > head && match(oldEnd - 1, newEnd - 1)) {
    oldEnd--;
    newEnd--;
  }
  const keys = new Map<string, string[]>();
  // 倒序入栈，使重复的同文 Token 总是先取原来靠前的一项。
  for (const token of from.slice(head, oldEnd).reverse()) {
    const matches = keys.get(token.content);
    if (matches) matches.push(token.key);
    else keys.set(token.content, [token.key]);
  }
  for (const token of to.slice(head, newEnd)) {
    const key = keys.get(token.content)?.pop();
    if (key !== undefined) token.key = key;
  }
}
async function prepareCode(
  object: Extract<SceneObject, { kind: 'code_stepper' }>,
): Promise<CodeStep[]> {
  const lang = isBundled(object.language) ? object.language : 'text';
  const highlighter = await getSingletonHighlighter({ langs: [lang], themes: ['github-light'] });
  let previous: KeyedTokensInfo | undefined;
  let previousPositions = new Map<string, number>();
  return object.steps.map((code, index) => {
    // TextMate 默认还有限时分词；0 关闭截断，冷准备不随 CPU 负载变化。
    const current = codeToKeyedTokens(highlighter, code, {
      lang,
      theme: 'github-light',
      tokenizeTimeLimit: 0,
    });
    // 同样的源代码可能在后续步骤重新出现，只有配对成功才继承旧键。
    for (const token of current.tokens) token.key = index + '-' + token.key;
    if (previous) inheritTokenKeys(previous, current);
    const tokens = positionTokens(current);
    const pairs = tokens.flatMap((token, to) => {
      const from = previousPositions.get(token.key);
      return from === undefined ? [] : [{ from, to }];
    });
    previous = current;
    previousPositions = new Map(tokens.map((t, i) => [t.key, i]));
    return { tokens, pairs };
  });
}

function prepareGraph(object: Extract<SceneObject, { kind: 'diagram_graph' }>): GraphGeometry {
  const graph = new Graph<GraphLabel, NodeLabel, EdgeLabel>({ multigraph: true });
  graph.setGraph({ rankdir: 'LR', ranksep: 40, nodesep: 20 });
  const key = (id: string) => 'n:' + id;
  for (const node of object.nodes)
    graph.setNode(key(node.id), { width: Math.max(48, textEm(node.label) * 18 + 24), height: 40 });
  for (const edge of object.edges)
    graph.setEdge(
      key(edge.from),
      key(edge.to),
      { width: textEm(edge.label ?? '') * 16, height: edge.label ? 20 : 0 },
      edge.id,
    );
  if (!object.nodes.length) return { width: 0, height: 0, nodes: [], edges: [] };
  layout(graph);
  return {
    width: graph.graph().width ?? 0,
    height: graph.graph().height ?? 0,
    nodes: object.nodes.map((node) => {
      const { x = 0, y = 0, width, height } = graph.node(key(node.id));
      // Dagre 的节点 x/y 是中心；保持这一语义，抽帧时才转换到图层坐标。
      return { ...node, x, y, width, height };
    }),
    edges: object.edges.map((edge) => ({
      id: edge.id,
      label: edge.label ?? '',
      points: graph.edge(key(edge.from), key(edge.to), edge.id).points ?? [],
    })),
  };
}

export async function prepareObject(
  object: SceneObject,
  theme: Readonly<WorkVisualTheme>,
): Promise<PreparedObject> {
  switch (object.kind) {
    case 'code_stepper':
      return { ...object, keyedSteps: await prepareCode(object) };
    case 'diagram_graph':
      return { ...object, graph: prepareGraph(object) };
    case 'math_formula': {
      const markup = katex.renderToString(object.latex, {
        throwOnError: false,
        output: 'html',
        trust: false,
        errorColor: theme.accent,
      });
      // 只重写 KaTeX 生成的样式属性。公式文字中碰巧出现的 CSS 词保持原样。
      const html = markup.replace(
        / style="([^"]*)"/g,
        (_attribute: string, style: string) =>
          ' style="' +
          style.replace(
            /(^|;)(color|border-color|background-color):[^;]+/g,
            (_declaration: string, start: string, property: string) =>
              start +
              property +
              ':' +
              (property === 'background-color' ? theme.background : theme.accent),
          ) +
          '"',
      );
      const struts = [...html.matchAll(/class="katex-strut" style="height:([\d.]+)em/g)];
      const heightEm = Math.max(1.2, ...struts.map((m) => Number(m[1])));
      const glyphs = html.replace(/<[^>]+>/g, '').replace(/&[^; ]+;/g, 'x');
      return { ...object, formula: { html, widthEm: Math.max(0.6, textEm(glyphs)), heightEm } };
    }
    default:
      return object;
  }
}

export function prepareAnnotation(effect: Extract<EffectSpec, { kind: 'annotation' }>): string[] {
  const generator = rough.generator();
  const options = { seed: hashStableSeed(effect.id), fillStyle: 'solid' };
  // 在统一的 100 × 100 坐标内固化笔画，横竖图使用同一组路径。
  function draw() {
    switch (effect.shape) {
      case 'circle':
        return generator.ellipse(50, 50, 94, 92, options);
      case 'underline':
        return generator.line(2, 92, 98, 92, options);
      case 'leader':
        return generator.linearPath(
          [
            [2, 96],
            [55, 12],
            [98, 12],
          ],
          options,
        );
    }
  }
  const drawable = draw();
  return generator.toPaths(drawable).map((path) => path.d);
}

/** 根据输入像素坐标和可选压感生成闭合自由笔迹；空轨迹返回空路径。 */
export function freehandOutline(
  points: readonly (Point & { readonly pressure?: number })[],
  sizePx = 8,
): string {
  const outline = getStroke(
    points.map((p) => [p.x, p.y, p.pressure ?? 0.5]),
    { size: sizePx, last: true, simulatePressure: !points.some((p) => p.pressure !== undefined) },
  );
  return outline.length ? 'M' + outline.map((p) => p.join(' ')).join(' L') + ' Z' : '';
}
