import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type Ref,
  type RefObject,
} from 'react';
import {
  detectCommandTrigger,
  type ComposerCommandTrigger,
  type ComposerSkillItem,
} from './composer-skills';
import {
  createSkillTokenNode,
  deleteCharsBeforeCaret,
  extractEditorState,
  extractTextBeforeCaret,
  findPreviousSkillToken,
  insertSkillTokenAtCaret,
  placeCaretAtEnd,
  setSelectionRange,
  syncExternalDraftToDom,
} from './inline-skill-dom';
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
  /** 换回某个对话时只还原 DOM：不放光标免得抢焦点，也不回调 onChange，草稿状态由调用方同步写回。 */
  readonly restore: (text: string, skills: readonly ComposerSkillItem[]) => void;
  readonly clear: () => void;
  readonly isEmpty: () => boolean;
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

const NAV_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End']);

function replaceRangeWithText(root: HTMLElement, deleteChars: number, insertText: string): void {
  root.focus();
  const range = deleteCharsBeforeCaret(root, deleteChars);
  if (!insertText) {
    setSelectionRange(range);
    return;
  }
  const textNode = document.createTextNode(insertText);
  range.insertNode(textNode);
  const after = document.createRange();
  after.setStart(textNode, insertText.length);
  after.collapse(true);
  setSelectionRange(after);
}

function useInlineSkillHandle(input: {
  ref: Ref<InlineSkillInputHandle>;
  editorRef: RefObject<HTMLDivElement | null>;
  emitChange: (detectTrigger?: boolean) => void;
  setDomContent: (text: string, skills?: readonly ComposerSkillItem[]) => void;
  onChange: (next: InlineSkillInputValue) => void;
}) {
  const { ref, editorRef, emitChange, setDomContent, onChange } = input;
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
        insertSkillTokenAtCaret(root, skill, replaceChars);
        emitChange(false);
      },
      replaceBeforeCaret: (deleteChars, insertText) => {
        const root = editorRef.current;
        if (!root) return;
        replaceRangeWithText(root, deleteChars, insertText);
        emitChange(true);
      },
      setDraft: (text, skills) => {
        setDomContent(text, skills);
        if (editorRef.current) placeCaretAtEnd(editorRef.current);
        emitChange(false);
      },
      restore: setDomContent,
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
    [editorRef, emitChange, onChange, setDomContent],
  );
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
        const before = detectTrigger && !composingRef.current ? extractTextBeforeCaret(root) : null;
        const trigger = before !== null ? detectCommandTrigger(before, before.length) : null;
        onChange({ text, skillIds, trigger });
      },
      [onChange],
    );

    const setDomContent = useCallback((text: string, skills?: readonly ComposerSkillItem[]) => {
      const root = editorRef.current;
      if (!root) return;
      root.replaceChildren();
      for (const skill of skills ?? []) root.appendChild(createSkillTokenNode(skill));
      if (text) root.appendChild(document.createTextNode(text));
      lastTextRef.current = text;
      setHasContent(Boolean(text) || Boolean(skills?.length));
    }, []);

    // 外部程序性更新草稿（如语音填入、快捷建议、清空发送、失败回滚）时同步 DOM，正常键入不碰 DOM 保护中文输入法。
    useEffect(() => {
      if (value === lastTextRef.current) return;
      const root = editorRef.current;
      if (!root) return;
      lastTextRef.current = value;
      setHasContent(syncExternalDraftToDom(root, value));
    }, [value]);

    useEffect(() => {
      if (autoFocus && !disabled) editorRef.current?.focus();
    }, [autoFocus, disabled]);

    useInlineSkillHandle({ ref, editorRef, emitChange, setDomContent, onChange });

    const handlePaste = useCallback(
      (e: ClipboardEvent<HTMLDivElement>) => {
        if (disabled) return;
        const imageFiles = Array.from(e.clipboardData?.items ?? [])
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
          const prevToken = editorRef.current ? findPreviousSkillToken(editorRef.current) : null;
          if (prevToken) {
            e.preventDefault();
            prevToken.remove();
            emitChange(true);
            return;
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
            if (NAV_KEYS.has(e.key)) emitChange(true);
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
