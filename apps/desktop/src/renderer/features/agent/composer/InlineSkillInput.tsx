import {
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react';
import { detectCommandTrigger, type ComposerSkillItem } from './composer-skills';
import {
  extractEditorState,
  extractTextBeforeCaret,
  findPreviousToken,
  syncExternalDraftToDom,
} from './inline-skill-dom';
import { draftNodes, createSkillTokenNode } from './inline/tokens';
import {
  useInlineSkillHandle,
  type InlineSkillInputHandle,
  type InlineSkillInputValue,
} from './inline/handle';
import type { InlineModel } from '../collaboration/names';
import s from './InlineSkillInput.module.css';
export type { InlineSkillInputHandle, InlineSkillInputValue };

export interface InlineSkillInputProps {
  readonly value: string;
  readonly model?: InlineModel | undefined;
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

/** 支持无边框紫色内联技能令牌（`[立方体] skill-name|`）的创作者提示词输入框。 */
export const InlineSkillInput = forwardRef<InlineSkillInputHandle, InlineSkillInputProps>(
  function InlineSkillInput(
    {
      value,
      model,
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
        const state = extractEditorState(root);
        const { text, skillIds } = state;
        lastTextRef.current = text;
        setHasContent(Boolean(text) || skillIds.length > 0);
        const before = detectTrigger && !composingRef.current ? extractTextBeforeCaret(root) : null;
        const trigger = before !== null ? detectCommandTrigger(before, before.length) : null;
        onChange({ ...state, trigger });
      },
      [onChange],
    );

    const setDomContent = useCallback(
      (text: string, skills?: readonly ComposerSkillItem[], model?: InlineModel) => {
        const root = editorRef.current;
        if (!root) return;
        root.replaceChildren(
          ...(skills ?? []).map(createSkillTokenNode),
          ...draftNodes(text, model),
        );
        lastTextRef.current = text;
        setHasContent(Boolean(text) || Boolean(skills?.length));
      },
      [],
    );

    // 外部程序性更新草稿（如语音填入、快捷建议、清空发送、失败回滚）时同步 DOM，正常键入不碰 DOM 保护中文输入法。
    useEffect(() => {
      if (value === lastTextRef.current) return;
      const root = editorRef.current;
      if (!root) return;
      lastTextRef.current = value;
      setHasContent(syncExternalDraftToDom(root, value, model));
    }, [value, model]);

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
          const prevToken = editorRef.current ? findPreviousToken(editorRef.current) : null;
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
          onClick={(e) => {
            if (e.target instanceof HTMLElement && e.target.dataset.modelId) e.target.remove();
            emitChange(true);
          }}
          onPaste={handlePaste}
          onBlur={onBlur}
        >
          {typeof window === 'undefined' ? value || null : null}
        </div>
      </div>
    );
  },
);
