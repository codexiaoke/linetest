/** 将用户文字和属性值转义，避免进入 SVG 或 HTML 标记。 */
export const escapeMarkup = (v: string) =>
  v
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
