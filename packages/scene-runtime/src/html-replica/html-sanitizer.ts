import { escapeMarkup } from '../core/escape-markup.js';
import { normalizeSceneCss, type HtmlSceneDiagnostic } from './html-css.js';

/** 无损规范化后的 HTML 片段与作用域样式表，不做任何标签、属性或现代 CSS 白名单剥离。 */
export interface NormalizedSceneHtml {
  readonly html: string;
  readonly css: string;
  readonly diagnostics: readonly HtmlSceneDiagnostic[];
}

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const SVG_TAG_CASE = canonicalNames(
  'svg g defs symbol use image path rect circle ellipse line polyline polygon text tspan ' +
    'linearGradient radialGradient stop clipPath mask pattern marker foreignObject filter ' +
    'feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting ' +
    'feDisplacementMap feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur ' +
    'feImage feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting ' +
    'feSpotLight feTile feTurbulence',
);

const SVG_ATTR_CASE = canonicalNames(
  'viewBox preserveAspectRatio pathLength gradientUnits gradientTransform patternUnits ' +
    'patternContentUnits patternTransform clipPathUnits maskUnits maskContentUnits ' +
    'filterUnits primitiveUnits markerUnits markerWidth markerHeight refX refY stdDeviation ' +
    'baseFrequency numOctaves stitchTiles surfaceScale diffuseConstant specularConstant ' +
    'specularExponent limitingConeAngle kernelMatrix targetX targetY edgeMode tableValues ' +
    'xChannelSelector yChannelSelector spreadMethod textLength lengthAdjust startOffset',
);

function canonicalNames(names: string): Map<string, string> {
  return new Map(names.split(' ').map((name) => [name.toLowerCase(), name]));
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  ensp: '\u2002',
  emsp: '\u2003',
  thinsp: '\u2009',
  ndash: '\u2013',
  mdash: '\u2014',
  bull: '\u2022',
  hellip: '\u2026',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
  times: '\u00d7',
  divide: '\u00f7',
  middot: '\u00b7',
  rarr: '\u2192',
  larr: '\u2190',
  uarr: '\u2191',
  darr: '\u2193',
  colon: ':',
};

/** 解码 HTML 命名与数值实体，输出时统一用 XML 五大基础实体转义，确保 SVG XML 光栅化绝不因 &nbsp; 等报错。 */
function decodeEntities(value: string): string {
  return value.replace(
    /&(?:#(x[\da-f]+|\d+);?|([a-z\d]+);)/gi,
    (entity, digits?: string, name?: string) => {
      if (name) {
        const lower = name.toLowerCase();
        return Object.hasOwn(NAMED_ENTITIES, lower) ? (NAMED_ENTITIES[lower] ?? '') : entity;
      }
      const code = Number(digits?.toLowerCase().startsWith('x') ? '0' + digits : digits);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
    },
  );
}

interface ParsedTag {
  readonly rawName: string;
  readonly lowerName: string;
  readonly closing: boolean;
  readonly empty: boolean;
  readonly attrs: string;
  readonly end: number;
}

/** 读取单个 HTML/SVG 标签，引号内的尖括号视为属性值。 */
function readTag(source: string, start: number): ParsedTag | undefined {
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
      const empty = source.charAt(i - 1) === '/';
      return {
        rawName: match[2],
        lowerName: match[2].toLowerCase(),
        closing: match[1] === '/',
        empty,
        attrs: source.slice(head.lastIndex, empty ? i - 1 : i),
        end: i + 1,
      };
    } else if (ch === '<') {
      return;
    }
  }
  return;
}

function parseAttrMap(attrText: string, inSvg: boolean): Map<string, string> {
  const attrs = new Map<string, string>();
  const tokens = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/g;
  for (const [, raw, dq, sq, bare] of attrText.matchAll(tokens)) {
    if (!raw) continue;
    const lower = raw.toLowerCase();
    // 禁止伪造宿主内部锚点容器属性，避免干扰离屏几何探针定位。
    if (lower === 'data-lt-content' || lower === 'data-lt-scene' || lower === 'data-lt-camera') {
      continue;
    }
    const key =
      inSvg && lower === 'xlink:href' ? 'href' : inSvg ? (SVG_ATTR_CASE.get(lower) ?? raw) : lower;
    attrs.set(key, decodeEntities(dq ?? sq ?? bare ?? ''));
  }
  return attrs;
}

function formatAttributes(attrs: ReadonlyMap<string, string>): string {
  return Array.from(attrs, ([k, v]) => ' ' + k + '="' + escapeMarkup(v) + '"').join('');
}

function findTagSubtreeEnd(source: string, tag: ParsedTag): number {
  if (tag.empty || VOID_TAGS.has(tag.lowerName)) return tag.end;
  const boundary = new RegExp('<(/?)' + tag.lowerName + '(?=[\\s/>])', 'gi');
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

/** 将 HTML `<video>` 无损映射为帧精确 `<img/>` 节点，支持从子 `<source src="...">` 提取素材地址。 */
function emitVideoAsFrameImage(
  source: string,
  tag: ParsedTag,
): { markup: string; nextPos: number } {
  const attrs = parseAttrMap(tag.attrs, false);
  const end = findTagSubtreeEnd(source, tag);
  if (!attrs.get('src')) {
    const inner = source.slice(tag.end, end);
    const srcMatch = /<source\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/i.exec(inner);
    const candidate = srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3];
    if (candidate) attrs.set('src', decodeEntities(candidate));
  }
  if (!attrs.get('src') && attrs.get('poster')) {
    attrs.set('src', attrs.get('poster') ?? '');
  }
  for (const mediaAttr of ['autoplay', 'controls', 'loop', 'muted', 'playsinline', 'poster']) {
    attrs.delete(mediaAttr);
  }
  return { markup: '<img' + formatAttributes(attrs) + '/>', nextPos: end };
}

function closeStackTo(stack: string[], name: string, output: string[]): void {
  const index = stack.lastIndexOf(name);
  if (index < 0) return;
  while (stack.length > index) output.push('</' + stack.pop() + '>');
}

function isInsideSvgContext(stack: readonly string[], lowerName: string): boolean {
  if (lowerName === 'svg') return true;
  let svgDepth = 0;
  let foreignDepth = 0;
  for (const item of stack) {
    if (item === 'svg') svgDepth++;
    else if (item === 'foreignObject') foreignDepth++;
  }
  return svgDepth > foreignDepth;
}

function emitStyleBlock(source: string, tag: ParsedTag, inSvg: boolean, output: string[]): number {
  const closeIdx = source.toLowerCase().indexOf('</style>', tag.end);
  const rawCss = source.slice(tag.end, closeIdx >= 0 ? closeIdx : source.length);
  const attrs = parseAttrMap(tag.attrs, inSvg);
  output.push('<style' + formatAttributes(attrs) + '>' + normalizeSceneCss(rawCss) + '</style>');
  return closeIdx >= 0 ? closeIdx + '</style>'.length : source.length;
}

function emitStandardOpenTag(
  tag: ParsedTag,
  name: string,
  inSvg: boolean,
  state: { readonly stack: string[]; readonly output: string[] },
): number {
  const attrs = parseAttrMap(tag.attrs, inSvg);
  if (name === 'svg' && !attrs.has('xmlns')) attrs.set('xmlns', 'http://www.w3.org/2000/svg');
  if (name === 'button' && !attrs.has('type')) attrs.set('type', 'button');
  const selfClosing = (!inSvg && VOID_TAGS.has(tag.lowerName)) || tag.empty;
  state.output.push('<' + name + formatAttributes(attrs) + (selfClosing ? '/>' : '>'));
  if (!selfClosing) state.stack.push(name);
  return tag.end;
}

function emitNormalizedTag(
  source: string,
  tag: ParsedTag,
  state: { readonly stack: string[]; readonly output: string[] },
): number {
  if (tag.lowerName === 'script') {
    return tag.closing ? tag.end : findTagSubtreeEnd(source, tag);
  }
  if (tag.lowerName === 'video') {
    if (tag.closing) return tag.end;
    const mapped = emitVideoAsFrameImage(source, tag);
    state.output.push(mapped.markup);
    return mapped.nextPos;
  }
  const inSvg = isInsideSvgContext(state.stack, tag.lowerName);
  const name = inSvg ? (SVG_TAG_CASE.get(tag.lowerName) ?? tag.rawName) : tag.lowerName;
  if (tag.closing) {
    closeStackTo(state.stack, name, state.output);
    return tag.end;
  }
  if (tag.lowerName === 'style' && !tag.empty) {
    return emitStyleBlock(source, tag, inSvg, state.output);
  }
  return emitStandardOpenTag(tag, name, inSvg, state);
}

function normalizeMarkup(source: string): string {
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
    pos = emitNormalizedTag(source, tag, { stack, output });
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

/** 与 TreeWalker 一样按节点计数，空白、隐藏节点和 SVG 文字也占序号。 */
export function sceneTextNodes(cleanHtml: string): string[] {
  const texts: string[] = [];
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
    pos = tag?.end ?? start + 1;
    if (!tag || tag.closing) continue;
    if (tag.lowerName === 'style') {
      const end = source.toLowerCase().indexOf('</style>', pos);
      pos = end >= 0 ? end + '</style>'.length : source.length;
      continue;
    }
    if ((tag.lowerName === 'pre' || tag.lowerName === 'textarea') && source.charAt(pos) === '\n') {
      pos++;
    }
    if (tag.lowerName === 'textarea') {
      const end = source.toLowerCase().indexOf('</textarea>', pos);
      if (end >= 0) {
        append(end);
        pos = end + '</textarea>'.length;
      }
    }
  }
  return texts;
}

/** 无损规范化 HTML 与样式表入口：不拦截任何视觉元素或现代 CSS，仅保证 XHTML 闭合合法。 */
export function normalizeCustomSceneHtml(html: string, css = ''): NormalizedSceneHtml {
  return {
    html: normalizeMarkup(html),
    css: normalizeSceneCss(css),
    diagnostics: [],
  };
}
