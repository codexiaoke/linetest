import { createSkillTokenNode, draftNodes } from './inline/tokens';
import type { InlineModel } from '../collaboration/names';
import type { ComposerSkillItem } from './composer-skills';

export function isSkillToken(node: Node): node is HTMLElement {
  return node.nodeType === Node.ELEMENT_NODE && Boolean((node as HTMLElement).dataset?.skillId);
}

/** 句中或句尾嵌入的技能在序列化为纯文本时保留可读名称，避免气泡正文出现空白缺口。 */
function formatInlineSkillMention(el: HTMLElement): string {
  const id = el.dataset.skillId ?? '';
  const label = (el.dataset.skillLabel ?? '').trim();
  if (!label) return '';
  if (id.startsWith('acp:$') && !/^acp:\$app-[0-9a-f]{16,}:/i.test(id)) return `$${label}`;
  return label;
}

function collectSkillToken(
  el: HTMLElement,
  seen: Set<string>,
  skillIds: string[],
  parts: string[],
): void {
  const id = el.dataset.skillId;
  if (!id) return;
  if (!seen.has(id)) {
    seen.add(id);
    skillIds.push(id);
  }
  if (!parts.some((chunk) => chunk.trim().length > 0)) return;
  const mention = formatInlineSkillMention(el);
  if (mention) parts.push(mention);
}

/** 遍历编辑区 DOM，提取纯文本与内联技能 ID 列表（顺序去重）。句首技能仅作顶部标签，句中/句尾技能保留名称防止留空。 */
export function extractEditorState(root: HTMLElement): {
  text: string;
  skillIds: string[];
  model?: InlineModel;
} {
  let model: InlineModel | undefined;
  const skillIds: string[] = [];
  const seen = new Set<string>();
  const parts: string[] = [];

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push((node.textContent ?? '').replace(/\u200B/g, ''));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.dataset.modelId && el.dataset.modelLabel) {
      model = { id: el.dataset.modelId, label: el.dataset.modelLabel, at: parts.join('').length };
      parts.push('@' + model.label);
      return;
    }
    if (el.dataset.skillId) {
      collectSkillToken(el, seen, skillIds, parts);
      return;
    }
    if (el.tagName === 'BR') {
      parts.push('\n');
      return;
    }
    const isBlock = el !== root && (el.tagName === 'DIV' || el.tagName === 'P');
    if (isBlock && parts.length > 0 && !parts[parts.length - 1]?.endsWith('\n')) parts.push('\n');
    for (const child of Array.from(el.childNodes)) walk(child);
  };

  walk(root);
  // Chromium 清空 contentEditable 后常残留单个尾随 <br>
  let text = parts.join('');
  if (text === '\n' && root.childNodes.length === 1 && root.firstChild?.nodeName === 'BR') {
    text = '';
  }
  return { text, skillIds, ...(model && { model }) };
}

interface CaretWalkContext {
  readonly root: HTMLElement;
  readonly anchorNode: Node;
  readonly anchorOffset: number;
  out: string;
  reached: boolean;
}

function visitAnchorNode(node: Node, ctx: CaretWalkContext): void {
  if (node.nodeType === Node.TEXT_NODE) {
    ctx.out += (node.textContent ?? '').slice(0, ctx.anchorOffset).replace(/\u200B/g, '');
    ctx.reached = true;
    return;
  }
  for (const child of Array.from(node.childNodes).slice(0, ctx.anchorOffset))
    walkBeforeCaret(child, ctx);
  ctx.reached = true;
}

function isInlineToken(el: HTMLElement) {
  return Boolean(el.dataset.skillId || el.dataset.modelId);
}
function walkBeforeCaret(node: Node, ctx: CaretWalkContext): void {
  if (ctx.reached) return;
  if (node === ctx.anchorNode) {
    visitAnchorNode(node, ctx);
    return;
  }
  if (node.nodeType === Node.TEXT_NODE) {
    ctx.out += (node.textContent ?? '').replace(/\u200B/g, '');
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const el = node as HTMLElement;
  if (isInlineToken(el)) {
    // 技能令牌视作空白分隔，紧随其后敲 /、$、@ 也能立刻唤起面板
    ctx.out += ' ';
    return;
  }
  if (el.tagName === 'BR') {
    ctx.out += '\n';
    return;
  }
  const isBlock = el !== ctx.root && (el.tagName === 'DIV' || el.tagName === 'P');
  if (isBlock && ctx.out.length > 0 && !ctx.out.endsWith('\n')) ctx.out += '\n';
  for (const child of Array.from(el.childNodes)) {
    walkBeforeCaret(child, ctx);
    if (ctx.reached) return;
  }
}

/** 提取光标之前用于检测 `/` / `$` / `@` 的平铺文本（技能令牌视作一个空白分隔符）。 */
export function extractTextBeforeCaret(root: HTMLElement): string | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return null;
  const { anchorNode, anchorOffset } = sel;
  if (!anchorNode || !root.contains(anchorNode)) return null;
  const ctx: CaretWalkContext = { root, anchorNode, anchorOffset, out: '', reached: false };
  walkBeforeCaret(root, ctx);
  return ctx.out;
}

/** 将光标移到编辑区末尾。 */
export function placeCaretAtEnd(root: HTMLElement): void {
  const range = document.createRange();
  range.selectNodeContents(root);
  range.collapse(false);
  setSelectionRange(range);
}

export function setSelectionRange(range: Range): void {
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

function deleteTrailingFromText(textNode: Text, endOffset: number, count: number, range: Range) {
  const take = Math.min(count, endOffset);
  if (take <= 0) return;
  const del = document.createRange();
  del.setStart(textNode, endOffset - take);
  del.setEnd(textNode, endOffset);
  del.deleteContents();
  range.setStart(textNode, del.startOffset);
  range.collapse(true);
}

/** 删除光标前的 N 个字符并返回删完后的 Range（若光标不在编辑区内则定位到末尾）。 */
export function deleteCharsBeforeCaret(root: HTMLElement, count: number): Range {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.anchorNode || !root.contains(sel.anchorNode)) {
    const endRange = document.createRange();
    endRange.selectNodeContents(root);
    endRange.collapse(false);
    return endRange;
  }
  const range = sel.getRangeAt(0).cloneRange();
  range.collapse(true);
  if (count <= 0) return range;
  if (range.startContainer.nodeType === Node.TEXT_NODE) {
    deleteTrailingFromText(range.startContainer as Text, range.startOffset, count, range);
    return range;
  }
  if (range.startContainer.nodeType === Node.ELEMENT_NODE) {
    // 光标落在元素节点边界上时，向前检查紧邻的文本节点
    const prev = range.startContainer.childNodes[range.startOffset - 1];
    if (prev && prev.nodeType === Node.TEXT_NODE) {
      deleteTrailingFromText(prev as Text, (prev as Text).data.length, count, range);
    }
  }
  return range;
}

/** 在光标紧邻左侧定位技能令牌，支持 Backspace 一次整块删除。 */
export function findPreviousToken(root: HTMLElement): HTMLElement | null {
  const sel = window.getSelection();
  if (!sel || !sel.isCollapsed || !sel.anchorNode || !root.contains(sel.anchorNode)) return null;
  if (sel.anchorNode === root && sel.anchorOffset > 0) {
    const prev = root.childNodes[sel.anchorOffset - 1];
    return prev instanceof HTMLElement && isInlineToken(prev) ? prev : null;
  }
  if (sel.anchorNode.nodeType === Node.TEXT_NODE && sel.anchorOffset === 0) {
    const prev = sel.anchorNode.previousSibling;
    return prev instanceof HTMLElement && isInlineToken(prev) ? prev : null;
  }
  return null;
}

export function insertSkillTokenAtCaret(
  root: HTMLElement,
  skill: ComposerSkillItem,
  replaceChars: number,
): void {
  root.focus();
  // 去重：若同技能已嵌入则仅删掉触发文本并把光标放回其后
  const existing = root.querySelector<HTMLElement>(`[data-skill-id="${CSS.escape(skill.id)}"]`);
  const range = deleteCharsBeforeCaret(root, replaceChars);
  if (existing) {
    const after = document.createRange();
    after.setStartAfter(existing);
    after.collapse(true);
    setSelectionRange(after);
    return;
  }
  insertToken(range, createSkillTokenNode(skill));
}

export function insertToken(range: Range, token: HTMLElement) {
  range.insertNode(token);
  const nextNode =
    token.nextSibling && token.nextSibling.nodeType === Node.TEXT_NODE
      ? (token.nextSibling as Text)
      : (token.parentNode?.insertBefore(document.createTextNode(''), token.nextSibling) ?? null);
  const after = document.createRange();
  if (nextNode) after.setStart(nextNode, 0);
  else after.setStartAfter(token);
  after.collapse(true);
  setSelectionRange(after);
}

/** 保留内联技能。替换节点会重置光标，只有焦点仍在输入框时才恢复到提示末尾。 */
export function syncExternalDraftToDom(
  root: HTMLElement,
  value: string,
  model?: InlineModel,
): boolean {
  const tokens = Array.from(root.childNodes).filter(isSkillToken);
  root.replaceChildren(...tokens, ...draftNodes(value, model));
  if (value && document.activeElement === root) placeCaretAtEnd(root);
  return Boolean(value || tokens.length);
}
