import type { Box, CodeStep, CodeToken, Part, PreparedObject } from '../core/frame-types.js';
import { clamp, mix } from '../motion/math-sampling.js';
import { panel, textPart } from './parts.js';

type WindowObject = Extract<PreparedObject, { kind: 'code_stepper' | 'terminal_box' }>;

/** `windowParts` 的布局与样式上下文。 */
export interface WindowPartsContext {
  readonly box: Box;
  readonly font: number;
  readonly unit: number;
  readonly position: number;
  readonly surface: string;
  readonly highlight: number;
}

interface WindowBodyLayout {
  readonly box: Box;
  readonly pad: number;
  readonly bodyTop: number;
  readonly font: number;
}

/** 两类窗口共用栏高和留白。极小对象等比收拢窗口栏，给正文保留空间。 */
export function windowParts(object: WindowObject, ctx: WindowPartsContext): Part[] {
  const { box, font, unit, position, surface, highlight } = ctx;
  const u = Math.min(unit, box.width / 160, box.height / 120);
  const header = 34 * u;
  const pad = Math.min(font * 0.7, box.width * 0.045);
  const bodyTop = header + pad;
  const parts: Part[] = [
    panel(box, 'background', 1, {
      fillHex: object.kind === 'code_stepper' ? object.editorBackground : surface,
      rx: 14 * u,
      stroke: highlight ? 'accent' : 'foreground',
      strokeWidth: u,
      strokeOpacity: 0.23 + 0.65 * highlight,
    }),
    panel({ x: u, y: u, width: box.width - 2 * u, height: header - u }, 'foreground', 0.045, {
      rx: 13 * u,
    }),
    panel({ x: u, y: header, width: box.width - 2 * u, height: u }, 'foreground', 0.13),
  ];
  if (highlight) parts.push(panel(box, 'accent', 0.1 * highlight, { rx: 14 * u }));
  for (const [i, fillHex] of ['#fa736d', '#edbf58', '#58c48a'].entries()) {
    parts.push(
      panel(
        { x: (14 + 15 * i) * u, y: header / 2 - 4.5 * u, width: 9 * u, height: 9 * u },
        'accent',
        1,
        { rx: 4.5 * u, fillHex },
      ),
    );
  }
  const labelFont = 14 * u;
  const labelY = (header - 1.25 * labelFont) / 2;
  const labelStyle = { fontFamily: 'sans', fontWeight: 600, chrome: true } as const;
  const layout: WindowBodyLayout = { box, pad, bodyTop, font };
  if (object.kind === 'terminal_box') {
    parts.push(
      textPart('Terminal', { x: 68 * u, y: labelY }, labelFont, {
        ...labelStyle,
        opacity: 0.78,
      }),
    );
    return [...parts, ...terminalLines(object.lines, position, layout)];
  }
  const label = textPart(object.language, { x: box.width - 20 * u, y: labelY }, labelFont, {
    ...labelStyle,
    opacity: 0.85,
    textAnchor: 'end',
  });
  parts.push(
    panel(
      { x: label.box.x - 8 * u, y: 6 * u, width: label.box.width + 16 * u, height: 22 * u },
      'foreground',
      0.06,
      { rx: 11 * u, stroke: 'foreground', strokeWidth: u, strokeOpacity: 0.14 },
    ),
    label,
  );
  return [...parts, ...codeBody(object, position, layout)];
}

function terminalLines(
  lines: readonly string[],
  position: number,
  layout: WindowBodyLayout,
): Part[] {
  const { pad, bodyTop, font } = layout;
  const parts: Part[] = [];
  const count = 1 + position;
  for (const [row, line] of lines.entries()) {
    if (row >= count) break;
    const y = bodyTop + row * font * 1.45;
    const opacity = clamp(count - row);
    const style = { fontFamily: 'mono', opacity } as const;
    if (line.startsWith('$')) {
      const prompt = textPart('$', { x: pad, y }, font, {
        ...style,
        ink: 'accent',
        fontWeight: 600,
      });
      parts.push(prompt, textPart(line.slice(1), { x: pad + prompt.box.width, y }, font, style));
    } else {
      parts.push(
        textPart(line, { x: pad, y }, font, {
          ...style,
          ink: line.startsWith('✓') ? 'accent' : 'foreground',
        }),
      );
    }
  }
  return parts;
}

function codeBody(
  object: Extract<WindowObject, { kind: 'code_stepper' }>,
  position: number,
  layout: WindowBodyLayout,
): Part[] {
  const { box, pad, bodyTop, font } = layout;
  const digits = String(object.maxLineCount).length;
  // 所有步骤共用字号与行号栏宽；前后步骤行数变化时，已配对的 token 不会整体跳位。
  const availableWidth = box.width - 2 * pad;
  const codeFont = clamp(
    Math.min(
      availableWidth / (object.maxLineEm + digits * 0.6 + 1),
      (box.height - bodyTop - pad) / (object.maxLineCount * 1.45),
    ),
    font * 0.75,
    font,
  );
  const lineHeight = 1.45 * codeFont;
  const gutterRight = pad + digits * codeFont * 0.6;
  const codeX = gutterRight + codeFont;
  const index = Math.floor(position);
  const p = position - index;
  const from = object.keyedSteps[index];
  const to = object.keyedSteps[index + 1];
  if (!from) return [];
  const parts: Part[] = [];
  const nextRows = p && to ? to.lineCount : from.lineCount;
  for (let row = 0; row < Math.max(from.lineCount, nextRows); row++) {
    let fade = 1;
    if (row >= from.lineCount) fade = p;
    if (row >= nextRows) fade = 1 - p;
    const numberFont = codeFont * 0.72;
    parts.push(
      textPart(
        String(row + 1),
        { x: gutterRight, y: bodyTop + row * lineHeight + (codeFont - numberFont) * 0.625 },
        numberFont,
        { opacity: 0.48 * fade, fontFamily: 'mono', textAnchor: 'end', chrome: true },
      ),
    );
  }
  function draw(token: CodeToken, column: number, row: number, opacity: number) {
    parts.push({
      ...textPart(
        token.text,
        { x: codeX + codeFont * column, y: bodyTop + row * lineHeight },
        codeFont,
        {
          ink: token.accent ? 'accent' : 'foreground',
          opacity,
          fontFamily: 'mono',
          ...(token.color ? { colorHex: token.color } : {}),
        },
      ),
      key: token.key,
    });
  }
  drawTokens(from, to, p, draw);
  return parts;
}

/** 仅按已固化的一对一键配对移动 token，开始和结束时只画该步的可见字。 */
function drawTokens(
  from: CodeStep,
  to: CodeStep | undefined,
  p: number,
  draw: (token: CodeToken, column: number, row: number, opacity: number) => void,
) {
  if (!p || !to) {
    for (const t of from.tokens) draw(t, t.columnEm, t.row, 1);
    return;
  }
  const pairs = new Map(to.pairs.map((pair) => [pair.from, pair.to]));
  const used = new Set(pairs.values());
  for (const [i, token] of from.tokens.entries()) {
    const j = pairs.get(i);
    const next = j === undefined ? undefined : to.tokens[j];
    if (next) {
      draw(
        p < 0.5 ? token : next,
        mix(token.columnEm, next.columnEm, p),
        mix(token.row, next.row, p),
        1,
      );
    } else {
      draw(token, token.columnEm, token.row, 1 - p);
    }
  }
  for (const [i, t] of to.tokens.entries()) if (!used.has(i)) draw(t, t.columnEm, t.row, p);
}
