/** 净化时按类别报告，避免逐帧重复罗列同一种问题。 */
export interface HtmlSceneDiagnostic {
  readonly code:
    | keyof typeof MESSAGES
    | 'camera_target'
    | 'scroll_target'
    | 'layout_unavailable'
    | 'text_truncated'
    | 'text_overflow'
    | 'text_occluded'
    | 'empty_opening'
    | 'edge_crowded'
    | 'sparse_frame'
    | 'outside_safe_area'
    | 'overlap';
  readonly message: string;
}

const MESSAGES = {
  unsafe_tag: '已移除危险标签及其内容',
  unsafe_svg: '已移除矢量图中的脚本或不安全引用',
  unsafe_attribute: '已移除事件或不支持的属性',
  external_resource: '已移除外部资源或不安全的链接',
  unsafe_css: '已移除不安全的样式',
  css_random: '已移除 CSS 随机函数，请用固定值或按帧计算',
  color_scheme: '已移除依赖系统或软件外观的样式，请使用固定颜色或作品主题色',
  css_motion: '已移除非逐帧控制的动效',
  css_unbalanced: '样式括号或引号不配对，已忽略整段样式',
  transform_3d: '三维变换会让文字发糊，改用平面的平移和缩放',
  hidden_opacity: '完全透明的元素请直接不输出，或用 display:none',
  will_change: '已移除 will-change，它会让推近时文字发糊',
  canvas: '文字下面垫画布会让文字发糊',
};

/** 同一帧共用一个诊断集合，按首次出现的顺序输出中文提示。 */
export class HtmlDiagnostics extends Set<keyof typeof MESSAGES> {
  toList(): HtmlSceneDiagnostic[] {
    return Array.from(this, (code) => ({ code, message: MESSAGES[code] }));
  }
}

/** 只允许页内片段和内嵌图片，SVG 数据仅供图片解码，不能作为文档打开。 */
export function isSceneImage(value: string): boolean {
  return (
    /^#[\w-]+$/.test(value) ||
    /^data:image\/(?:png|jpeg|webp|svg\+xml);base64,[\da-z+/]+={0,2}$/i.test(value) ||
    /^data:image\/svg\+xml(?:;charset=utf-8)?,(?:%[\da-f]{2}|[\w.,:/=+~-])+$/i.test(value)
  );
}

type CssPart = { text: string; end: string };

interface CssTokenizerState {
  readonly parts: CssPart[];
  readonly stack: string[];
  quote: string;
  text: string;
  depth: number;
}

function stepCssBoundary(ch: string, state: CssTokenizerState): 'ok' | 'fail' | 'none' {
  if (ch === '(' || ch === '[') {
    state.stack.push(ch === '(' ? ')' : ']');
    state.text += ch;
    return 'ok';
  }
  if (ch === ')' || ch === ']') {
    if (state.stack.pop() !== ch) return 'fail';
    state.text += ch;
    return 'ok';
  }
  if (ch !== '{' && ch !== '}' && !(ch === ';' && !state.stack.length)) return 'none';
  if (state.stack.length) return 'fail';
  if (ch === '{') state.depth++;
  if (ch === '}' && --state.depth < 0) return 'fail';
  state.parts.push({ text: state.text.trim(), end: ch });
  state.text = '';
  return 'ok';
}

function stepQuotedChar(ch: string, state: CssTokenizerState): boolean {
  if (/[\r\n\f]/.test(ch)) return false;
  if (ch === state.quote) state.quote = '';
  state.text += ch;
  return true;
}

function isBalanced(state: CssTokenizerState): boolean {
  return !state.quote && state.stack.length === 0 && state.depth === 0;
}

/**
 * 只在字符串、函数、属性选择器之外断句。先校验完整输入再输出任何规则，
 * 防止多余右括号提前结束宿主的 @scope，或残缺注释吞掉后面的强制样式。
 */
function tokenizeCss(source: string): CssPart[] | undefined {
  const state: CssTokenizerState = { parts: [], stack: [], quote: '', text: '', depth: 0 };
  for (let i = 0; i < source.length; i++) {
    const ch = source.charAt(i);
    if (ch === '\\') {
      state.text += ch + source.charAt(++i);
      continue;
    }
    if (state.quote) {
      if (!stepQuotedChar(ch, state)) return;
      continue;
    }
    if (ch === '"' || ch === "'") {
      state.quote = ch;
      state.text += ch;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      if (end < 0) return;
      i = end + 1;
      continue;
    }
    const boundary = stepCssBoundary(ch, state);
    if (boundary === 'fail') return;
    if (boundary === 'none') state.text += ch;
  }
  if (!isBalanced(state)) return;
  if (state.text.trim()) state.parts.push({ text: state.text.trim(), end: '' });
  return state.parts;
}

function hasUnsafeResource(value: string): boolean {
  // image-set 等接受裸字符串地址，不能仅检查 url()。未完整匹配的 url 一律拒绝。
  if (/(?:image(?:-set)?|src|paint)\s*\(|(?:java|vb)script\s*:/i.test(value)) return true;
  const rest = value.replace(
    /url\s*\([ \r\n\t\f]*(?:"([^"()]*)"|'([^'()]*)'|([^\s"'()]*))[ \r\n\t\f]*\)/gi,
    (original, double?: string, single?: string, bare?: string) =>
      isSceneImage(double ?? single ?? bare ?? '') ? '' : original,
  );
  return /url\s*\(/i.test(rest);
}

function unsafeSyntax(text: string): boolean {
  // 同一帧还可能按 XML 解码为截图，不透传实体、转义、重新拼成的注释或 style 终止符。
  return /[\\<&@{}]|\/\*|\]\]>/.test(text);
}

// CSS Color 4 第 6.2 节及附录 A。浏览器仍会将已废弃的关键字映射到现行系统颜色。
const SYSTEM_COLORS = (
  'AccentColor AccentColorText ActiveText ButtonBorder ButtonFace ButtonText Canvas CanvasText ' +
  'Field FieldText GrayText Highlight HighlightText LinkText Mark MarkText SelectedItem SelectedItemText VisitedText ' +
  'ActiveBorder ActiveCaption AppWorkspace Background ButtonHighlight ButtonShadow CaptionText ' +
  'InactiveBorder InactiveCaption InactiveCaptionText InfoBackground InfoText Menu MenuText Scrollbar ' +
  'ThreeDDarkShadow ThreeDFace ThreeDHighlight ThreeDLightShadow ThreeDShadow Window WindowFrame WindowText'
).split(' ');

// if(media(...)) 可在声明内查询配色，无需 @media。按完整 CSS 标识符匹配，保留 --canvas 和 url(#Mark)。
const COLOR_SCHEME_KEYWORD = new RegExp(
  String.raw`(?<![#\w\u0080-\uffff-])(?:prefers-color-scheme|${SYSTEM_COLORS.join('|')})(?![\w\u0080-\uffff-])`,
  'i',
);

const UNSAFE_CSS_KEY_RE = /^(?:behavior|-moz-binding|caret-color|anchor-name|anchor-scope)$/i;
const TRANSFORM_3D_RE =
  /(?:rotate[xy]|(?:rotate|translate|scale|matrix)3d|(?:translate|scale)z|perspective)\s*[( :]/i;
const ZERO_OPACITY_RE = /^[+-]?(?:0+(?:\.0*)?|\.0+)%?\s*(?:!important)?$/i;

function classifyBlockedDeclaration(
  colon: number,
  key: string,
  value: string,
  text: string,
): keyof typeof MESSAGES | undefined {
  const functions = value.replace(/"[^"]*"|'[^']*'/g, ' ');
  if (/^will-change$/i.test(key)) return 'will_change';
  if (/^(?:-\w+-)?(?:transition|animation)/i.test(key)) return 'css_motion';
  if (
    colon <= 0 ||
    !/^[-a-z][\w-]*$/i.test(key) ||
    unsafeSyntax(text) ||
    UNSAFE_CSS_KEY_RE.test(key) ||
    // attr(... type(*)) 能把任意属性内容重新解析成 CSS，绕开声明净化。普通文本 attr() 仍保留。
    /\btype\s*\(\s*\*\s*\)/i.test(functions) ||
    /expression\s*\(/i.test(value)
  ) {
    return 'unsafe_css';
  }
  if (
    /^color-scheme$/i.test(key) ||
    /(?<![\w\u0080-\uffff-])light-dark\s*\(/i.test(functions) ||
    COLOR_SCHEME_KEYWORD.test(functions)
  ) {
    return 'color_scheme';
  }
  // 自定义属性和 var() 回退值也能在计算样式时触发随机取值。引号内的文案不执行。
  if (/\brandom(?:-item)?\s*\(/i.test(functions)) return 'css_random';
  if (hasUnsafeResource(value)) return 'external_resource';
  return undefined;
}

function declaration(text: string, diagnostics: HtmlDiagnostics): string {
  if (!text) return '';
  const colon = text.indexOf(':');
  const key = text.slice(0, colon).trim();
  const value = text.slice(colon + 1).trim();
  const blocked = classifyBlockedDeclaration(colon, key, value, text);
  if (blocked) {
    diagnostics.add(blocked);
    return '';
  }
  if (TRANSFORM_3D_RE.test(text)) diagnostics.add('transform_3d');
  if (/^opacity$/i.test(key) && ZERO_OPACITY_RE.test(value)) diagnostics.add('hidden_opacity');
  return key + ':' + value;
}

function isSafeRuleSelector(text: string, depth: number, sheet: boolean): boolean {
  return depth === 0 && sheet && Boolean(text) && !unsafeSyntax(text) && !hasUnsafeResource(text);
}

interface CssBlockState {
  selector: string;
  depth: number;
  readonly declarations: string[];
  readonly rules: string[];
}

function flushClosedRule(state: CssBlockState): void {
  if (state.selector && state.declarations.length) {
    state.rules.push(state.selector + '{' + state.declarations.join(';') + '}');
  }
  state.selector = '';
  state.declarations.length = 0;
}

function processCssPart(
  part: CssPart,
  sheet: boolean,
  diagnostics: HtmlDiagnostics,
  state: CssBlockState,
): void {
  const { text, end } = part;
  if (end === '{') {
    if (isSafeRuleSelector(text, state.depth, sheet)) state.selector = text;
    else diagnostics.add('unsafe_css');
    state.depth++;
    return;
  }
  const inAllowedBlock =
    (sheet && state.depth === 1 && Boolean(state.selector)) || (!sheet && state.depth === 0);
  if (inAllowedBlock) {
    const safe = declaration(text, diagnostics);
    if (safe) state.declarations.push(safe);
  } else if (!state.depth && text) {
    diagnostics.add('unsafe_css');
  }
  if (end === '}' && --state.depth === 0 && sheet) flushClosedRule(state);
}

/** 内联样式和样式表走同一声明过滤器。仅重建普通规则，整块跳过所有 at 规则及嵌套规则。 */
export function sanitizeSceneCss(
  source: string,
  diagnostics: HtmlDiagnostics,
  sheet = false,
): string {
  const parts = tokenizeCss(source);
  if (!parts) {
    diagnostics.add('css_unbalanced');
    return '';
  }
  const state: CssBlockState = { selector: '', depth: 0, declarations: [], rules: [] };
  for (const part of parts) processCssPart(part, sheet, diagnostics, state);
  return sheet ? state.rules.join('') : state.declarations.join(';');
}
