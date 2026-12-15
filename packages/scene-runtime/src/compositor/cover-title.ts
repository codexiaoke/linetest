import { escapeMarkup } from '../core/escape-markup.js';
import type { EvaluatedFrame } from '../core/frame-types.js';
import { textEm } from '../core/geometry.js';

/** 标题长时优先找平衡的词界，中文逐字切行，固定字宽估算不依赖宿主字体加载顺序。 */
function titleLines(title: string) {
  if (textEm(title) <= 8) return [title];
  const chars = Array.from(title);
  let best = [title];
  let score = Infinity;
  for (let i = 1; i < chars.length; i++) {
    const a = chars.slice(0, i).join('').trimEnd();
    const b = chars.slice(i).join('').trimStart();
    const penalty =
      /[a-z0-9]$/i.test(a) && /^[a-z0-9]/i.test(b) && !/\s/.test(chars[i] ?? '') ? 2 : 0;
    const cost = Math.abs(textEm(a) - textEm(b)) + penalty;
    if (cost < score) {
      score = cost;
      best = [a, b];
    }
  }
  return best;
}

/** 固化封面标题的归一化占位和字形排版。返回的渲染函数只接受已合成的单帧 SVG 与候选位置。 */
export function prepareCoverTitle(frame: EvaluatedFrame, title: string, subtitle?: string) {
  const { widthPx: w, heightPx: h, aspectRatio } = frame.viewport;
  const { background, foreground, accent } = frame.theme;
  const portrait = aspectRatio === '9:16';
  const unit = Math.min(w, h);
  const lines = titleLines(title);
  const pad = unit * 0.042;
  const available = w * (portrait ? 0.87 : 0.61) - 2 * pad;
  const em = Math.max(...lines.map((line) => textEm(line)), 1);
  const font = Math.min(unit * (portrait ? 0.152 : 0.162), available / em);
  const rule = unit * 0.083;
  const subFont = subtitle
    ? Math.min(unit * 0.049, (available - rule - pad) / Math.max(1, textEm(subtitle)))
    : 0;
  const lineHeight = font * 1.12;
  const width =
    Math.max(font * em, subtitle ? subFont * textEm(subtitle) + rule + pad : 0, unit * 0.27) +
    2 * pad;
  const height = lines.length * lineHeight + (subtitle ? subFont * 1.35 + pad * 0.5 : 0) + 2 * pad;
  const top = portrait ? 0.115 : 0.092;
  const bottom = (portrait ? 0.8 : 0.82) - height / h;
  const placements = [top, bottom, (top + bottom) / 2].flatMap((y, row) =>
    [0.065, 0.935 - width / w].map((x, column) => ({
      placement: row + '-' + column,
      box: { x, y, width: width / w, height: height / h },
    })),
  );
  // 把用户文字当作纯文本。沿用成片 SVG 根节点的已转义字体，与工作台主题隔离。
  function render(svg: string, placement: string) {
    const selected = placements.find((p) => p.placement === placement);
    if (!selected || !svg.endsWith('</svg>')) throw new Error('缺少封面位置或成片画面');
    const text = (
      line: string,
      pos: { x: number; y: number },
      style: { size: number; weight: number },
    ) =>
      `<text x="${pos.x}" y="${pos.y}" dominant-baseline="central" font-size="${style.size}" font-weight="${style.weight}" fill="${foreground}" textLength="${textEm(line) * style.size}" lengthAdjust="spacingAndGlyphs">${escapeMarkup(line)}</text>`;
    const first = pad + lineHeight / 2;
    const content = lines
      .map((line, i) =>
        text(line, { x: pad, y: first + i * lineHeight }, { size: font, weight: 900 }),
      )
      .join('');
    const baseline = height - pad - 0.675 * subFont;
    const secondary = subtitle
      ? text(subtitle, { x: pad * 2 + rule, y: baseline }, { size: subFont, weight: 550 })
      : '';
    // 仅在文字附近柔化明暗反差，不给实拍画面另盖整块底板。
    const shadow = `drop-shadow(0 ${unit * 0.003}px ${unit * 0.006}px ${background})`;
    const ruleY = subtitle ? baseline - unit * 0.004 : height - pad * 0.6;
    const overlay = `<g transform="translate(${selected.box.x * w} ${selected.box.y * h})">
      <defs><radialGradient id="lt-cover-tone"><stop stop-color="${background}" stop-opacity="0.68"/><stop offset="1" stop-color="${background}" stop-opacity="0"/></radialGradient></defs>
      <ellipse cx="${width / 2}" cy="${height / 2}" rx="${width * 0.67}" ry="${height * 0.84}" fill="url(#lt-cover-tone)"/>
      <g style="filter:${shadow}">${content}${secondary}</g>
      <rect x="${pad}" y="${ruleY}" width="${rule}" height="${unit * 0.009}" fill="${accent}"/>
    </g>`;
    return svg.slice(0, -6) + overlay + '</svg>';
  }
  return { placements, render };
}
