import {
  formatSceneTemplateHeader,
  TICKS_PER_SECOND,
  type NewsProductOverlayId,
} from '@linetest/contracts';
import { newsProductOverlayLayout } from '@linetest/scene-runtime';

const bug = `
  const start = props.live ? 134 : 26;
  if (props.live) {
    const pulse = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(seconds * Math.PI * 2));
    dot(31, 37, 8, '#f34c52', pulse);
    text('直播', 51, 37, 60, 26, 700);
    bar(113, 21, 2, 32, ink, .3);
  }
  g.font = '500 25px ' + family;
  const clockWidth = props.timeLabel ? Math.min(w - start - 58, 44 + g.measureText(props.timeLabel).width) : 0;
  const titleWidth = w - start - 26 - clockWidth;
  text(props.title, start, 37, titleWidth, 32, 750);
  if (props.timeLabel) {
    bar(start + titleWidth + 20, 23, 2, 28, ink, .32);
    text(props.timeLabel, w - 24, 37, clockWidth - 40, 25, 500, ink, 'right');
  }
  bar(0, 0, 6, h, accent);`;

const ticker = `
  const labelWidth = 60 + Array.from(props.label).length * 34;
  bar(0, 0, 8, h, accent);
  text(props.label, labelWidth / 2, h / 2, labelWidth - 36, 34, 750, accent, 'center');
  bar(labelWidth, 21, 2, h - 42, ink, .38);
  const start = labelWidth + 24;
  g.beginPath();
  g.rect(start, 0, w - start - 24, h);
  g.clip();
  // 整组实测字宽加分隔点间距即周期。首尾是同一条无限带，不按片段时长重置位置。
  g.font = '550 34px ' + family;
  const widths = props.items.map(item => g.measureText(item).width);
  const period = widths.reduce((sum, width) => sum + width + 96, 0);
  let x = start - (seconds * props.speed) % period;
  while (x < w) {
    props.items.forEach((item, i) => {
      if (x < w && x + widths[i] >= start) text(item, x, h / 2, widths[i] + 1, 34, 550);
      x += widths[i] + 96;
      dot(x - 48, h / 2, 5, accent);
    });
  }`;

const quote = `
  text('“', 28, 85, 86, 119, 800, accent);
  const start = 114;
  const maxWidth = w - start - 40;
  // 将行首禁则标点和前字视为整体，按剩余字数均衡折行；最长一行统一决定字号。
  const groups = [];
  for (const ch of props.quote) {
    if (groups.length && '，。！？、：；…—）】》」』”’％,.!?:;)]% '.includes(ch)) groups[groups.length - 1] += ch;
    else groups.push(ch);
  }
  const lines = [];
  const count = layout.quoteLines;
  for (let i = 0; i < count && groups.length; i++) {
    let n = Math.ceil(groups.length / (count - i));
    // 同等长度时优先在就近的完整分句后换行。
    if (i + 1 < count) {
      for (const offset of [0, -1, 1, -2, 2]) {
        const candidate = n + offset;
        if (candidate > 0 && candidate < groups.length && /[，。！？；：,.!?]$/.test(groups[candidate - 1])) {
          n = candidate;
          break;
        }
      }
    }
    lines.push(groups.splice(0, n).join(''));
  }
  g.font = '600 42px ' + family;
  const widest = Math.max(...lines.map(line => g.measureText(line).width));
  const size = Math.min(42, 42 * maxWidth / widest);
  lines.forEach((line, i) => text(line, start, 56 + 56 * i, maxWidth, size, 600));
  const byline = h - (props.source ? 78 : 43);
  bar(start, byline - 2, 46, 4, accent);
  text(props.author, start + 64, byline, maxWidth - 64, 30, 700);
  if (props.source) text(props.source, start + 64, byline + 37, maxWidth - 64, 23, 450, ink, 'left', .76);`;

const part = `
  const px = (layout.point.x * ctx.width - x0) / unit;
  const py = (layout.point.y * ctx.height - y0) / unit;
  const edge = px < 0 ? 0 : w;
  g.beginPath();
  g.moveTo(px, py);
  g.lineTo(px + (px < 0 ? 1 : -1) * Math.min(108, Math.abs(edge - px) * .62), h / 2);
  g.lineTo(edge, h / 2);
  g.lineWidth = 4;
  g.strokeStyle = accent;
  g.stroke();
  const pulse = Math.min(1, Math.max(seconds / .38, ctx.progress * 3));
  if (pulse < 1) dot(px, py, 9 + 14 * pulse, accent, .55 * (1 - pulse));
  dot(px, py, 11, theme.background);
  dot(px, py, 8, accent);
  bar(px < 0 ? 0 : w - 5, 15, 5, h - 30, accent);
  text(props.title, 28, 41, w - 56, 34, 700);
  if (props.detail) text(props.detail, 28, 87, w - 56, 24, 450, ink, 'left', .82);`;

const spec = `
  bar(30, 30, 6, 38, accent);
  text(props.title, 54, 49, w - 84, 36, 750);
  const t = props.countUp ? Math.min(1, Math.max(seconds / .9, ctx.progress * 2)) : 1;
  props.rows.forEach((row, index) => {
    const y = 89 + index * 78;
    bar(30, y, w - 60, 1.5, ink, .2);
    const target = String(row.value);
    const precision = (target.split('.')[1] || '').length;
    const value = t === 1 ? target : (row.value * (1 - (1 - t) ** 3)).toFixed(precision);
    const unitWidth = row.unit ? Math.min(100, 16 + Array.from(row.unit).length * 23) : 0;
    text(row.name, 30, y + 39, 208, 27, 500, ink, 'left', .86);
    text(value, w - 30 - unitWidth, y + 39, w - 288 - unitWidth, 42, 720, accent, 'right');
    if (row.unit) text(row.unit, w - 30, y + 42, unitWidth - 12, 23, 500, ink, 'right');
  });`;

const price = `
  const amount = value => props.currency + (Number.isInteger(value) ? value : value.toFixed(2));
  bar(30, 0, 68, 6, accent);
  if (props.promo) text(props.promo, 30, 44, w - 60, 29, 650);
  const y = props.promo ? 122 : 70;
  text(amount(props.price), 26, y, w - 56, 86, 800, accent);
  if (props.originalPrice !== undefined) {
    const old = amount(props.originalPrice);
    text(old, 32, h - 41, w - 64, 30, 450, ink, 'left', .72);
    bar(30, h - 43, Math.min(w - 60, g.measureText(old).width + 6), 3, ink, .86);
  }`;

const templates = {
  overlay_news_bug: ['新闻角标', 10, bug],
  overlay_news_ticker: ['滚动快讯', 12, ticker],
  overlay_quote_card: ['引语卡', 6, quote],
  overlay_part_callout: ['部件标注', 4, part],
  overlay_spec_card: ['参数卡', 5, spec],
  overlay_price_tag: ['价格标签', 4, price],
} as const;

/** 动态模板仅独立试跑用的布局数字可能落后于变量当前值。只归一化生成器写入的
 * 规范 JSON 数字，保留结构、版本和全部可执行代码，包括读取 preparedLayouts 的分支。
 */
export function boundNewsProductSourceIdentity(source: string) {
  return source.replace(/^const layouts = (.+);$/m, (line, json: string) => {
    try {
      const layout: unknown = JSON.parse(json);
      if (JSON.stringify(layout) !== json) return line;
      return (
        'const layouts = ' +
        JSON.stringify(layout, (_key, value: unknown) => (typeof value === 'number' ? 0 : value)) +
        ';'
      );
    } catch {
      return line;
    }
  });
}

/** 与素材容器一样，将两种画幅的几何值写入独立源码，不将用户文字拼入脚本。 */
export function buildNewsProductSource(
  id: NewsProductOverlayId,
  props: Readonly<Record<string, unknown>>,
  // 有绑定时使用准备态计算的几何值，独立试跑仍可使用制卡时的布局。旧模板源码保持不变。
  bound = false,
) {
  const [label, durationSec, draw] = templates[id];
  const meta = {
    id,
    label,
    category: 'overlay',
    runtime: 'canvas2d',
    durationTicks: durationSec * TICKS_PER_SECOND,
  } as const;
  const layouts = newsProductOverlayLayout(id, props);
  const code = `${formatSceneTemplateHeader(id)}
const id = '${id}';
const layouts = ${JSON.stringify(layouts)};
function newsProductLayout(ctx) {
  return ${bound ? '(ctx.props.preparedLayouts || layouts)' : 'layouts'}[ctx.height > ctx.width ? '9:16' : '16:9'];
}
export function measureElements(ctx) {
  const {x,y,width,height} = newsProductLayout(ctx).box;
  return [{id, box:{x:x*ctx.width,y:y*ctx.height,width:width*ctx.width,height:height*ctx.height}, opaqueBackdrop:false}];
}
export function renderFrame(ctx) {
  ctx.clear();
  const {ctx2d:g, props, theme, fps, localFrame, totalFrames} = ctx;
  const layout = newsProductLayout(ctx);
  const unit = Math.min(ctx.width, ctx.height) / 1080;
  const x0 = layout.panel.x * ctx.width, y0 = layout.panel.y * ctx.height;
  const w = layout.panel.width * ctx.width / unit, h = layout.panel.height * ctx.height / unit;
  const ink = theme.foreground, accent = props.accentColor || theme.accent, family = theme.fontFamily;
  const seconds = localFrame * fps.denominator / fps.numerator;
  // 取帧中心的透明度，短片段也保留可见帧。角标整段常驻。
  const edgeFrames = Math.min(totalFrames / 2, .24 * fps.numerator / fps.denominator);
  const alpha = id === 'overlay_news_bug' ? 1 : Math.min(1, (Math.min(localFrame, totalFrames-1-localFrame)+.5) / edgeFrames);
  function bar(x,y,width,height,color,opacity=1) {
    g.globalAlpha = alpha * opacity;
    g.fillStyle = color;
    g.fillRect(x,y,width,height);
  }
  function dot(x,y,r,color,opacity=1) {
    g.globalAlpha = alpha * opacity;
    g.fillStyle = color;
    g.beginPath();
    g.arc(x,y,r,0,Math.PI*2);
    g.fill();
  }
  function text(value,x,y,width,size,weight,color=ink,align='left',opacity=1) {
    g.globalAlpha = alpha * opacity;
    g.font = weight + ' ' + size + 'px ' + family;
    g.fillStyle = color;
    g.textAlign = align;
    g.textBaseline = 'middle';
    g.fillText(value,x,y,width);
  }
  g.save();
  g.translate(x0,y0);
  g.scale(unit,unit);
  g.beginPath();
  g.roundRect(0,0,w,h,${id === 'overlay_news_ticker' ? 0 : id === 'overlay_news_bug' ? 10 : 16});
  g.globalAlpha = alpha * .92;
  g.fillStyle = theme.surface || theme.background;
  g.fill();
  g.globalAlpha = alpha;
  ${draw}
  g.restore();
}
`;
  return { meta, code };
}
