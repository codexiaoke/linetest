import { sanitizeCustomSceneSvg } from '../custom-scene/custom-scene.js';
import { escapeMarkup } from '../core/escape-markup.js';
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

function isAllowedResourceAttribute(tagName: string, key: string, value: string): boolean {
  const image = (tagName === 'img' && key === 'src') || (tagName === 'image' && key === 'href');
  const fragment =
    (tagName === 'a' || tagName === 'use') && key === 'href' && value.startsWith('#');
  return (image || fragment) && isSceneImage(value);
}

function sanitizeAttributeValue(
  tagName: string,
  key: string,
  rawValue: string,
  ctx: { readonly svg: boolean; readonly diagnostics: HtmlDiagnostics },
): string | undefined {
  if (key === 'style') {
    const safe = sanitizeSceneCss(rawValue, ctx.diagnostics);
    return safe || undefined;
  }
  if (key === 'src' || key === 'href') {
    const trimmed = rawValue.trim();
    if (isAllowedResourceAttribute(tagName, key, trimmed)) return trimmed;
    ctx.diagnostics.add('external_resource');
    return undefined;
  }
  if (ctx.svg && SVG_STYLES.has(key)) {
    // SVG 的几何与呈现属性也能求值 CSS 函数、加载资源。
    const safe = sanitizeSceneCss(key + ':' + rawValue, ctx.diagnostics);
    if (!safe.startsWith(key + ':') || safe.includes(';')) return undefined;
    return safe.slice(key.length + 1);
  }
  if (!ATTRIBUTES.has(key) && !(ctx.svg ? SVG_ATTRIBUTES : HTML_ATTRIBUTES).has(key)) {
    ctx.diagnostics.add('unsafe_attribute');
    return undefined;
  }
  return rawValue;
}

function cleanAttributes(tag: Tag, svg: boolean, diagnostics: HtmlDiagnostics): string {
  const attrs = new Map<string, string>();
  const tokens = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/g;
  for (const [, raw, dq, sq, bare] of tag.attrs.matchAll(tokens)) {
    if (!raw) continue;
    const attribute = raw.toLowerCase();
    // 统一使用 SVG 2 的 href，使独立 SVG 图片不依赖额外的 xlink 命名空间。
    const key = svg && attribute === 'xlink:href' ? 'href' : attribute;
    const decoded = decodeEntities(dq ?? sq ?? bare ?? '');
    const value = sanitizeAttributeValue(tag.name, key, decoded, { svg, diagnostics });
    if (value === undefined) continue;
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

function closeStackTo(stack: string[], name: string, output: string[]): void {
  // 只闭合当前片段自己打开的元素，不能越过镜头或 foreignObject 边界。
  const index = stack.lastIndexOf(name);
  if (index < 0) return;
  while (stack.length > index) output.push('</' + stack.pop() + '>');
}

function emitAllowedTag(
  tag: Tag,
  svg: boolean,
  state: {
    readonly diagnostics: HtmlDiagnostics;
    readonly stack: string[];
    readonly output: string[];
  },
): void {
  const name = svg ? SVG.get(tag.name) : tag.name;
  if (!name || (!svg && !HTML.has(name))) return;
  if (tag.closing) {
    closeStackTo(state.stack, name, state.output);
    return;
  }
  if (name === 'canvas') state.diagnostics.add('canvas');
  const attrs = cleanAttributes(tag, svg, state.diagnostics);
  const ns = name === 'svg' ? ' xmlns="http://www.w3.org/2000/svg"' : '';
  state.output.push('<' + name + ns + attrs + (VOID.has(name) ? '/>' : '>'));
  if (VOID.has(name)) return;
  if (tag.empty) state.output.push('</' + name + '>');
  else state.stack.push(name);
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
    emitAllowedTag(tag, svg, { diagnostics, stack, output });
  }
  while (stack.length) output.push('</' + stack.pop() + '>');
  return output.join('');
}

/** 诊断只显示前 16 个码点，测量时仍用完整文字定位，避免相同前缀错配。 */
export function sceneTextSnippets(cleanHtml: string): string[] {
  return sceneTextNodes(cleanHtml).map((text) =>
    Array.from(text.trim().replace(/\s+/gu, ' ')).slice(0, 16).join(''),
  );
}

/** 与 TreeWalker 一样按节点计数，空白、隐藏节点和 SVG 文字也占序号。净化已合并注释两侧的正文。 */
export function sceneTextNodes(cleanHtml: string): string[] {
  const texts: string[] = [];
  // Chromium 在建树前归一化换行，并吞掉 pre / textarea 开头的一个换行。
  const source = cleanHtml.replace(/\r\n?/gu, '\n').replaceAll('\0', '');
  let pos = 0;
  const append = (end: number) => {
    if (end <= pos) return;
    texts.push(decodeEntities(source.slice(pos, end)));
  };
  while (pos < source.length) {
    const start = source.indexOf('<', pos);
    if (start < 0) {
      append(source.length);
      break;
    }
    append(start);
    const tag = readTag(source, start);
    // 复用净化器的引号规则，属性值里的 > 不能切出额外的文字节点。
    pos = tag?.end ?? start + 1;
    if (!tag || tag.closing) continue;
    if ((tag.name === 'pre' || tag.name === 'textarea') && source[pos] === '\n') pos++;
    if (tag.name === 'textarea') {
      // textarea 内部是单个可解实体的文本节点，嵌套标签也按字面显示。
      const end = source.indexOf('</textarea>', pos);
      if (end >= 0) {
        append(end);
        pos = end + '</textarea>'.length;
      }
    }
  }
  return texts;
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
