/** HTML 画面布局与取景诊断项，仅报告真实几何测量与取景异常，不对任何 CSS 或视觉风格做限制。 */
export interface HtmlSceneDiagnostic {
  readonly code:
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
    | 'text_overlap'
    | 'pointer_offscreen'
    | 'overlap';
  readonly message: string;
}

interface CssBalanceState {
  quote: string;
  inComment: boolean;
  braces: number;
}

function stepCssChar(safe: string, index: number, state: CssBalanceState): number {
  const ch = safe.charAt(index);
  if (state.inComment) {
    if (ch === '*' && safe.charAt(index + 1) === '/') {
      state.inComment = false;
      return index + 1;
    }
    return index;
  }
  if (state.quote) {
    if (ch === '\\') return index + 1;
    if (ch === state.quote) state.quote = '';
    return index;
  }
  if (ch === '/' && safe.charAt(index + 1) === '*') {
    state.inComment = true;
    return index + 1;
  }
  if (ch === '"' || ch === "'") state.quote = ch;
  else if (ch === '{') state.braces++;
  else if (ch === '}' && state.braces > 0) state.braces--;
  return index;
}

/**
 * 无损封闭作者样式表：完整保留全部现代 CSS（嵌套、`@` 规则、3D 透视、滤镜、混合模式与 `lt-asset://` 引用），
 * 仅转义潜在的 `</style` 结束序列并补齐末尾未闭合的注释、引号与花括号，防止逃出宿主 `@scope` 块。
 */
export function normalizeSceneCss(source: string): string {
  if (!source) return '';
  const safe = source.replace(/<\/style/gi, '<\\/style');
  const state: CssBalanceState = { quote: '', inComment: false, braces: 0 };
  for (let i = 0; i < safe.length; i++) {
    i = stepCssChar(safe, i, state);
  }
  const suffix =
    state.quote +
    (state.inComment ? '*/' : '') +
    (state.braces > 0 ? '}'.repeat(state.braces) : '');
  return safe + suffix;
}
