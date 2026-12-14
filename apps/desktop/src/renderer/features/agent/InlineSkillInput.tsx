import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react';
import {
  detectCommandTrigger,
  type ComposerCommandTrigger,
  type ComposerSkillItem,
} from './ComposerMenus';
import s from './InlineSkillInput.module.css';

export interface InlineSkillInputValue {
  readonly text: string;
  readonly skillIds: readonly string[];
  readonly trigger: ComposerCommandTrigger | null;
}

export interface InlineSkillInputHandle {
  readonly focus: () => void;
  readonly insertSkill: (skill: ComposerSkillItem, replaceChars?: number) => void;
  readonly replaceBeforeCaret: (deleteChars: number, insertText: string) => void;
  readonly setDraft: (text: string, skills?: readonly ComposerSkillItem[]) => void;
  readonly clear: () => void;
  readonly isEmpty: () => boolean;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 生成与 Hugeicons CubeIcon 视觉一致的内联立方体 SVG 节点，用于嵌入 contentEditable。 */
function createCubeSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', s.skillTokenIcon ?? '');
  const paths = [
    'M12 2.75L20 7.35V16.65L12 21.25L4 16.65V7.35L12 2.75Z',
    'M12 12L20 7.35',
    'M12 12L4 7.35',
    'M12 12V21.25',
  ];
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.8');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
  }
  return svg;
}

function createSkillTokenNode(skill: Pick<ComposerSkillItem, 'id' | 'label'>): HTMLSpanElement {
  const span = document.createElement('span');
  span.contentEditable = 'false';
  span.dataset.skillId = skill.id;
  span.dataset.skillLabel = skill.label;
  span.className = s.skillToken ?? '';
  span.appendChild(createCubeSvg());
  const labelEl = document.createElement('span');
  labelEl.textContent = skill.label;
  span.appendChild(labelEl);
  return span;
}

function isSkillToken(node: Node): node is HTMLElement {
  return node.nodeType === Node.ELEMENT_NODE && Boolean((node as HTMLElement).dataset?.skillId);
}

/** 遍历编辑区 DOM，提取纯文本与内联技能 ID 列表（顺序去重）。 */
function extractEditorState(root: HTMLElement): { text: string; skillIds: string[] } {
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
    if (el.dataset.skillId) {
      const id = el.dataset.skillId;
      if (!seen.has(id)) {
        seen.add(id);
        skillIds.push(id);
      }
      return;
    }
    if (el.tagName === 'BR') {
      parts.push('\n');
      return;
    }
    const isBlock = el !== root && (el.tagName === 'DIV' || el.tagName === 'P');
    if (isBlock && parts.length > 0 && !parts[parts.length - 1]?.endsWith('\n')) {
      parts.push('\n');
    }
    for (const child of Array.from(el.childNodes)) {
      walk(child);
    }
  };

  walk(root);
  // Chromium 清空 contentEditable 后常残留单个尾随 <br>
  let text = parts.join('');
  if (text === '\n' && root.childNodes.length === 1 && root.firstChild?.nodeName === 'BR') {
    text = '';
  }
  return { text, skillIds };
}

/** 提取光标之前用于检测 `/` / `$` / `@` 的平铺文本（技能令牌视作一个空白分隔符）。 */
function extractTextBeforeCaret(root: HTMLElement): string | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return null;
  const anchorNode = sel.anchorNode;
  const anchorOffset = sel.anchorOffset;
  if (!anchorNode || !root.contains(anchorNode)) return null;

  let out = '';
  let reached = false;

  const walk = (node: Node) => {
    if (reached) return;
    if (node === anchorNode) {
      if (node.nodeType === Node.TEXT_NODE) {
        out += (node.textContent ?? '').slice(0, anchorOffset).replace(/\u200B/g, '');
        reached = true;
        return;
      }
      const children = Array.from(node.childNodes);
      for (let i = 0; i < anchorOffset && i < children.length; i++) {
        const child = children[i];
        if (child) walk(child);
      }
      reached = true;
      return;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      out += (node.textContent ?? '').replace(/\u200B/g, '');
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.dataset.skillId) {
      // 技能令牌视作空白分隔，紧随其后敲 /、$、@ 也能立刻唤起面板
      out += ' ';
      return;
    }
    if (el.tagName === 'BR') {
      out += '\n';
      return;
    }
    const isBlock = el !== root && (el.tagName === 'DIV' || el.tagName === 'P');
    if (isBlock && out.length > 0 && !out.endsWith('\n')) {
      out += '\n';
    }
    for (const child of Array.from(el.childNodes)) {
      walk(child);
      if (reached) return;
    }
  };

  walk(root);
  return out;
}

/** 将光标移到编辑区末尾。 */
function placeCaretAtEnd(root: HTMLElement) {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(root);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

/** 删除光标前的 N 个字符并返回删完后的 Range（若光标不在编辑区内则定位到末尾）。 */
function deleteCharsBeforeCaret(root: HTMLElement, count: number): Range {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.anchorNode || !root.contains(sel.anchorNode)) {
    const endRange = document.createRange();
    endRange.selectNodeContents(root);
    endRange.collapse(false);
    return endRange;
  }

  const range = sel.getRangeAt(0).cloneRange();
  range.collapse(true);

  if (count > 0 && range.startContainer.nodeType === Node.TEXT_NODE) {
    const textNode = range.startContainer as Text;
    const take = Math.min(count, range.startOffset);
    if (take > 0) {
      const del = document.createRange();
      del.setStart(textNode, range.startOffset - take);
      del.setEnd(textNode, range.startOffset);
      del.deleteContents();
      range.setStart(textNode, del.startOffset);
      range.collapse(true);
    }
  } else if (count > 0 && range.startContainer.nodeType === Node.ELEMENT_NODE) {
    // 光标落在元素节点边界上时，向前检查紧邻的文本节点
    const prev = range.startContainer.childNodes[range.startOffset - 1];
    if (prev && prev.nodeType === Node.TEXT_NODE) {
      const textNode = prev as Text;
      const len = textNode.data.length;
      const take = Math.min(count, len);
      if (take > 0) {
        const del = document.createRange();
        del.setStart(textNode, len - take);
        del.setEnd(textNode, len);
        del.deleteContents();
        range.setStart(textNode, len - take);
        range.collapse(true);
      }
    }
  }

  return range;
}

export interface InlineSkillInputProps {
  readonly value: string;
  readonly placeholder: string;
  readonly disabled?: boolean | undefined;
  readonly autoFocus?: boolean | undefined;
  readonly ariaLabel?: string | undefined;
  readonly onChange: (next: InlineSkillInputValue) => void;
  readonly onKeyDown?: ((e: KeyboardEvent<HTMLDivElement>) => void) | undefined;
  readonly onKeyUp?: ((e: KeyboardEvent<HTMLDivElement>) => void) | undefined;
  readonly onBlur?: (() => void) | undefined;
  readonly onPasteImages?: ((files: readonly File[]) => void) | undefined;
}

/** 支持无边框紫色内联技能令牌（`[立方体] skill-name|`）的创作者提示词输入框。 */
export const InlineSkillInput = forwardRef<InlineSkillInputHandle, InlineSkillInputProps>(
  function InlineSkillInput(
    {
      value,
      placeholder,
      disabled,
      autoFocus,
      ariaLabel = '智能体指令',
      onChange,
      onKeyDown,
      onKeyUp,
      onBlur,
      onPasteImages,
    },
    ref,
  ) {
    const editorRef = useRef<HTMLDivElement | null>(null);
    const composingRef = useRef(false);
    const lastTextRef = useRef('');
    const [hasContent, setHasContent] = useState(Boolean(value));

    const emitChange = useCallback(
      (detectTrigger = true) => {
        const root = editorRef.current;
        if (!root) return;
        const { text, skillIds } = extractEditorState(root);
        lastTextRef.current = text;
        setHasContent(Boolean(text) || skillIds.length > 0);
        let trigger: ComposerCommandTrigger | null = null;
        if (detectTrigger && !composingRef.current) {
          const before = extractTextBeforeCaret(root);
          if (before !== null) {
            trigger = detectCommandTrigger(before, before.length);
          }
        }
        onChange({ text, skillIds, trigger });
      },
      [onChange],
    );

    const setDomContent = useCallback((text: string, skills?: readonly ComposerSkillItem[]) => {
      const root = editorRef.current;
      if (!root) return;
      root.replaceChildren();
      if (skills?.length) {
        for (const skill of skills) {
          root.appendChild(createSkillTokenNode(skill));
        }
      }
      if (text) {
        root.appendChild(document.createTextNode(text));
      }
      lastTextRef.current = text;
      setHasContent(Boolean(text) || Boolean(skills?.length));
    }, []);

    // 外部程序性更新草稿（如语音填入、快捷建议、清空发送、失败回滚）时同步 DOM，正常键入不碰 DOM 保护中文输入法。
    useEffect(() => {
      if (value === lastTextRef.current) return;
      const root = editorRef.current;
      if (!root) return;
      if (!value) {
        const { skillIds } = extractEditorState(root);
        // 仅当文本变化且非保留内联技能的清空时重置
        if (skillIds.length === 0) {
          root.replaceChildren();
          lastTextRef.current = '';
          setHasContent(false);
        } else {
          // 保留现有内联技能，只移除文本节点
          for (const node of Array.from(root.childNodes)) {
            if (!isSkillToken(node)) root.removeChild(node);
          }
          lastTextRef.current = '';
          setHasContent(true);
        }
        return;
      }
      // 保留已有内联技能并在其后替换文本
      const existingTokens = Array.from(root.childNodes).filter(isSkillToken);
      root.replaceChildren(...existingTokens, document.createTextNode(value));
      lastTextRef.current = value;
      setHasContent(true);
    }, [value]);

    useEffect(() => {
      if (autoFocus && !disabled) {
        editorRef.current?.focus();
      }
    }, [autoFocus, disabled]);

    useImperativeHandle(
      ref,
      () => ({
        focus: () => {
          const root = editorRef.current;
          if (!root) return;
          root.focus();
          placeCaretAtEnd(root);
        },
        insertSkill: (skill, replaceChars = 0) => {
          const root = editorRef.current;
          if (!root) return;
          root.focus();
          // 去重：若同技能已嵌入则仅删掉触发文本并把光标放回其后
          const existing = root.querySelector<HTMLElement>(
            `[data-skill-id="${CSS.escape(skill.id)}"]`,
          );
          const range = deleteCharsBeforeCaret(root, replaceChars);
          if (existing) {
            const after = document.createRange();
            after.setStartAfter(existing);
            after.collapse(true);
            const sel = window.getSelection();
            sel?.removeAllRanges();
            sel?.addRange(after);
            emitChange(false);
            return;
          }
          const token = createSkillTokenNode(skill);
          range.insertNode(token);
          const nextNode =
            token.nextSibling && token.nextSibling.nodeType === Node.TEXT_NODE
              ? (token.nextSibling as Text)
              : (token.parentNode?.insertBefore(document.createTextNode(''), token.nextSibling) ??
                null);
          const after = document.createRange();
          if (nextNode) {
            after.setStart(nextNode, 0);
          } else {
            after.setStartAfter(token);
          }
          after.collapse(true);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(after);
          emitChange(false);
        },
        replaceBeforeCaret: (deleteChars, insertText) => {
          const root = editorRef.current;
          if (!root) return;
          root.focus();
          const range = deleteCharsBeforeCaret(root, deleteChars);
          if (insertText) {
            const textNode = document.createTextNode(insertText);
            range.insertNode(textNode);
            const after = document.createRange();
            after.setStart(textNode, insertText.length);
            after.collapse(true);
            const sel = window.getSelection();
            sel?.removeAllRanges();
            sel?.addRange(after);
          } else {
            const sel = window.getSelection();
            sel?.removeAllRanges();
            sel?.addRange(range);
          }
          emitChange(true);
        },
        setDraft: (text, skills) => {
          setDomContent(text, skills);
          const root = editorRef.current;
          if (root) placeCaretAtEnd(root);
          emitChange(false);
        },
        clear: () => {
          setDomContent('', []);
          onChange({ text: '', skillIds: [], trigger: null });
        },
        isEmpty: () => {
          const root = editorRef.current;
          if (!root) return true;
          const { text, skillIds } = extractEditorState(root);
          return !text && skillIds.length === 0;
        },
      }),
      [emitChange, onChange, setDomContent],
    );

    const handlePaste = useCallback(
      (e: ClipboardEvent<HTMLDivElement>) => {
        if (disabled) return;
        const items = Array.from(e.clipboardData?.items ?? []);
        const imageFiles = items
          .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
          .map((item) => item.getAsFile())
          .filter((file): file is File => Boolean(file));
        if (imageFiles.length > 0 && onPasteImages) {
          e.preventDefault();
          onPasteImages(imageFiles);
          return;
        }
        // 纯文本粘贴，避免从网页粘贴带入杂乱 HTML 样式
        const plain = e.clipboardData?.getData('text/plain');
        if (plain !== undefined) {
          e.preventDefault();
          document.execCommand('insertText', false, plain);
          emitChange(true);
        }
      },
      [disabled, emitChange, onPasteImages],
    );

    const handleKeyDown = useCallback(
      (e: KeyboardEvent<HTMLDivElement>) => {
        // Backspace 紧跟在技能令牌后时，一次按键整块删掉该技能令牌
        if (e.key === 'Backspace' && !e.nativeEvent.isComposing && !composingRef.current) {
          const root = editorRef.current;
          const sel = window.getSelection();
          if (root && sel && sel.isCollapsed && sel.anchorNode && root.contains(sel.anchorNode)) {
            let prevToken: HTMLElement | null = null;
            if (sel.anchorNode === root && sel.anchorOffset > 0) {
              const prev = root.childNodes[sel.anchorOffset - 1];
              if (prev && isSkillToken(prev)) prevToken = prev;
            } else if (sel.anchorNode.nodeType === Node.TEXT_NODE && sel.anchorOffset === 0) {
              const prev = sel.anchorNode.previousSibling;
              if (prev && isSkillToken(prev)) prevToken = prev;
            }
            if (prevToken) {
              e.preventDefault();
              prevToken.remove();
              emitChange(true);
              return;
            }
          }
        }
        onKeyDown?.(e);
      },
      [emitChange, onKeyDown],
    );

    return (
      <div className={s.wrap}>
        {!hasContent && (
          <div className={s.placeholder} aria-hidden="true">
            {placeholder}
          </div>
        )}
        <div
          ref={editorRef}
          role="textbox"
          aria-multiline="true"
          aria-label={ariaLabel}
          aria-disabled={disabled || undefined}
          data-disabled={disabled || undefined}
          contentEditable={!disabled}
          suppressContentEditableWarning
          spellCheck={false}
          className={s.editor}
          onInput={() => emitChange(true)}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
            emitChange(true);
          }}
          onKeyDown={handleKeyDown}
          onKeyUp={(e) => {
            onKeyUp?.(e);
            if (
              e.key === 'ArrowLeft' ||
              e.key === 'ArrowRight' ||
              e.key === 'Home' ||
              e.key === 'End'
            ) {
              emitChange(true);
            }
          }}
          onClick={() => emitChange(true)}
          onPaste={handlePaste}
          onBlur={onBlur}
        >
          {typeof window === 'undefined' ? value || null : null}
        </div>
      </div>
    );
  },
);
