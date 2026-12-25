import { useImperativeHandle, type Ref, type RefObject } from 'react';
import type { ComposerCommandTrigger, ComposerSkillItem } from '../composer-skills';
import {
  deleteCharsBeforeCaret,
  extractEditorState,
  insertSkillTokenAtCaret,
  placeCaretAtEnd,
  setSelectionRange,
} from '../inline-skill-dom';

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

export function useInlineSkillHandle(input: {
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
