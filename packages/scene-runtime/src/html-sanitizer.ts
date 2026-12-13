import { sanitizeCustomSceneSvg } from './custom-scene.js';
import { escapeMarkup } from './escape-markup.js';
import {
  HtmlDiagnostics,
  isSceneImage,
  sanitizeSceneCss,
  type HtmlSceneDiagnostic,
} from './html-css.js';

/** 已重写的界面片段与独立样式表。调用方仍需将样式放入当前片段的作用域。 */
export interface SanitizedSceneHtml {
  readonly html: string;
  readonly css: string;
  readonly diagnostics: readonly HtmlSceneDiagnostic[];
}

const HTML = new Set(
  (
    'div span main section article aside header footer nav h1 h2 h3 h4 h5 h6 p br hr b strong i em u s ' +
    'del ins small sub sup mark time pre code kbd samp blockquote figure figcaption a ul ol li dl dt dd ' +
    'table thead tbody tfoot tr th td caption colgroup col img button input textarea select option ' +
    'optgroup label fieldset legend progress meter canvas'
  ).split(' '),
);
const VOID = new Set(['br', 'hr', 'img', 'input', 'col', 'embed', 'link', 'meta', 'base']);
const BLOCKED = new Set(
  'script iframe object embed link meta base form style foreignobject template noscript animate animatemotion animatetransform set'.split(
    ' ',
  ),
);
const ATTRIBUTES = new Set(
  'id class style title role aria-label aria-hidden data-lt-id data-lt-press width height dir lang hidden'.split(
    ' ',
  ),
);
const HTML_ATTRIBUTES = new Set(
  'alt type value placeholder checked disabled readonly selected multiple min max step rows cols size colspan rowspan span start'.split(
    ' ',
  ),
);
const SVG = canonicalNames(
  'svg g defs symbol use image path rect circle ellipse line polyline polygon text tspan linearGradient radialGradient stop clipPath mask pattern marker',
);
const SVG_ATTRIBUTES = canonicalNames(
  'viewBox preserveAspectRatio d x y x1 y1 x2 y2 cx cy r rx ry dx dy points pathLength offset gradientUnits gradientTransform patternUnits markerWidth markerHeight refX refY orient',
);
const SVG_STYLES = new Set(
  (
    'x y x1 y1 x2 y2 dx dy width height r rx ry cx cy offset markerwidth markerheight refx refy ' +
    'fill fill-opacity fill-rule stroke stroke-width stroke-linecap stroke-linejoin stroke-opacity ' +
    'stroke-dasharray stroke-dashoffset opacity transform clip-path clip-rule mask filter stop-color ' +
    'stop-opacity font-size font-family font-weight text-anchor dominant-baseline color marker-start marker-end'
  ).split(' '),
);

function canonicalNames(names: string) {
  return new Map(names.split(' ').map((name) => [name.toLowerCase(), name]));
}

// 先解实体再做资源和样式检查，输出时重新转义，浏览器不会再将未知实体解出第二层语法。
function decodeEntities(value: string): string {
  const named: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: '\u00a0',
    colon: ':',
  };
  return value.replace(
    /&(?:#(x[\da-f]+|\d+);?|([a-z]+);)/gi,
    (entity, digits?: string, name?: string) => {
      if (name) return Object.hasOwn(named, name) ? (named[name] ?? entity) : entity;
      const code = Number(digits?.toLowerCase().startsWith('x') ? '0' + digits : digits);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
    },
  );
}

interface Tag {
  name: string;
  closing: boolean;
  empty: boolean;
  attrs: string;
  end: number;
}

/** 引号内的尖括号属于属性值。不完整的标签只作为文字处理，绝不复制原始标签。 */
function readTag(source: string, start: number): Tag | undefined {
  const head = /<(\/?)([a-z][\w:-]*)(?=[\s/>])/iy;
  head.lastIndex = start;
  const match = head.exec(source);
  if (!match?.[2]) return;
  let quote = '';
  for (let i = head.lastIndex; i < source.length; i++) {
    const ch = source.charAt(i);
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      const empty = source[i - 1] === '/';
      return {
        name: match[2].toLowerCase(),
        closing: match[1] === '/',
        empty,
        attrs: source.slice(head.lastIndex, empty ? i - 1 : i),
        end: i + 1,
      };
    } else if (ch === '<') return;
  }
  return;
}

function cleanAttributes(tag: Tag, svg: boolean, diagnostics: HtmlDiagnostics): string {
  const attrs = new Map<string, string>();
  const tokens = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/g;
  for (const [, raw, dq, sq, bare] of tag.attrs.matchAll(tokens)) {
    if (!raw) continue;
    const attribute = raw.toLowerCase();
    // 统一使用 SVG 2 的 href，使独立 SVG 图片不依赖额外的 xlink 命名空间。
    const key = svg && attribute === 'xlink:href' ? 'href' : attribute;
    let value = decodeEntities(dq ?? sq ?? bare ?? '');
    if (key === 'style') {
      value = sanitizeSceneCss(value, diagnostics);
      if (!value) continue;
    } else if (key === 'src' || key === 'href') {
      value = value.trim();
      const image =
        (tag.name === 'img' && key === 'src') || (tag.name === 'image' && key === 'href');
      const fragment =
        (tag.name === 'a' || tag.name === 'use') && key === 'href' && value.startsWith('#');
      if (!(image || fragment) || !isSceneImage(value)) {
        diagnostics.add('external_resource');
        continue;
      }
    } else if (svg && SVG_STYLES.has(key)) {
      // SVG 的几何与呈现属性也能求值 CSS 函数、加载资源。
      const safe = sanitizeSceneCss(key + ':' + value, diagnostics);
      if (!safe.startsWith(key + ':') || safe.includes(';')) continue;
      value = safe.slice(key.length + 1);
    } else if (!ATTRIBUTES.has(key) && !(svg ? SVG_ATTRIBUTES : HTML_ATTRIBUTES).has(key)) {
      diagnostics.add('unsafe_attribute');
      continue;
    }
    attrs.set(svg ? (SVG_ATTRIBUTES.get(key) ?? key) : key, value);
  }
  if (tag.name === 'button') attrs.set('type', 'button');
  return Array.from(attrs, ([key, value]) => ' ' + key + '="' + escapeMarkup(value) + '"').join('');
}

/** 跳过同名嵌套子树。缺少闭合标签时丢弃剩余内容，避免危险节点的内容重新进入正文。 */
function subtreeEnd(source: string, tag: Tag): number {
  if (tag.empty || VOID.has(tag.name)) return tag.end;
  const boundary = new RegExp('<(/?)' + tag.name + '(?=[\\s/>])', 'gi');
  boundary.lastIndex = tag.end;
  let depth = 1;
  for (let match = boundary.exec(source); match; match = boundary.exec(source)) {
    const next = readTag(source, match.index);
    if (!next) continue;
    boundary.lastIndex = next.end;
    if (next.closing && --depth === 0) return next.end;
    if (!next.closing && !next.empty) depth++;
  }
  return source.length;
}

function cleanMarkup(source: string, diagnostics: HtmlDiagnostics, svg: boolean): string {
  const output: string[] = [];
  const stack: string[] = [];
  let pos = 0;
  while (pos < source.length) {
    const start = source.indexOf('<', pos);
    output.push(escapeMarkup(decodeEntities(source.slice(pos, start < 0 ? source.length : start))));
    if (start < 0) break;
    if (source.startsWith('<!--', start)) {
      const end = source.indexOf('-->', start + 4);
      if (end < 0) break;
      pos = end + 3;
      continue;
    }
    const tag = readTag(source, start);
    if (!tag) {
      output.push('&lt;');
      pos = start + 1;
      continue;
    }
    pos = tag.end;
    if (BLOCKED.has(tag.name)) {
      diagnostics.add('unsafe_tag');
      if (!tag.closing) pos = subtreeEnd(source, tag);
      continue;
    }
    if (!svg && tag.name === 'svg' && !tag.closing) {
      pos = subtreeEnd(source, tag);
      const raw = source.slice(start, pos);
      const safe = sanitizeCustomSceneSvg(raw);
      if (safe !== raw) diagnostics.add('unsafe_svg');
      // 旧 SVG 净化器之后仍对白名单属性统一重写，补足无引号、实体和样式等输入。
      output.push(cleanMarkup(safe, diagnostics, true));
      continue;
    }
    const name = svg ? SVG.get(tag.name) : tag.name;
    if (!name || (!svg && !HTML.has(name))) continue;
    if (tag.closing) {
      // 只闭合当前片段自己打开的元素，不能越过镜头或 foreignObject 边界。
      const index = stack.lastIndexOf(name);
      if (index >= 0) while (stack.length > index) output.push('</' + stack.pop() + '>');
      continue;
    }
    if (name === 'canvas') diagnostics.add('canvas');
    const attrs = cleanAttributes(tag, svg, diagnostics);
    const ns = name === 'svg' ? ' xmlns="http://www.w3.org/2000/svg"' : '';
    output.push('<' + name + ns + attrs + (VOID.has(name) ? '/>' : '>'));
    if (VOID.has(name)) continue;
    if (tag.empty) output.push('</' + name + '>');
    else stack.push(name);
  }
  while (stack.length) output.push('</' + stack.pop() + '>');
  return output.join('');
}

/** 不依赖 DOM 的界面净化入口，返回安全标记、普通 CSS 规则与本帧去重诊断。 */
export function sanitizeCustomSceneHtml(html: string, css = ''): SanitizedSceneHtml {
  const diagnostics = new HtmlDiagnostics();
  return {
    html: cleanMarkup(html, diagnostics, false),
    css: sanitizeSceneCss(css, diagnostics, true),
    diagnostics: diagnostics.toList(),
  };
}
