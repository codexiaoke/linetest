import {
  useLayoutEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
} from 'react';
import type { VoiceNoteTarget } from '@linetest/contracts';
import type {
  ComposerCommandTrigger,
  ComposerSkillItem,
  DraftAttachment,
} from '../../composer/composer-skills';
import type { InlineSkillInputHandle } from '../../composer/InlineSkillInput';
import type { useDirectorComposer } from '../../composer/useDirectorComposer';
import { draftKey, saveDraft, takeDraft, type SavedDraft } from './draft-memory';

interface DraftValues {
  readonly draft: string;
  readonly model?: SavedDraft['model'];
  readonly selectedSkillIds: readonly string[];
  readonly availableSkills: readonly ComposerSkillItem[];
  readonly attachments: readonly DraftAttachment[];
  readonly voiceNote: VoiceNoteTarget | undefined;
}

export interface ComposerLifecycleOptions extends DraftValues {
  readonly composer: ReturnType<typeof useDirectorComposer> | undefined;
  readonly workId: string | undefined;
  readonly activeConversationId: string | undefined;
  readonly composerInputRef: RefObject<InlineSkillInputHandle | null>;
  readonly hasVoiceDraftRef: MutableRefObject<boolean>;
  readonly setModel?: (model: SavedDraft['model']) => void;
  readonly setDraft: Dispatch<SetStateAction<string>>;
  readonly setVoiceNote: Dispatch<SetStateAction<VoiceNoteTarget | undefined>>;
  readonly setSelectedSkillIds: Dispatch<SetStateAction<string[]>>;
  readonly setAttachments: Dispatch<SetStateAction<DraftAttachment[]>>;
  readonly setCommandTrigger: Dispatch<SetStateAction<ComposerCommandTrigger | null>>;
  readonly setPlusOpen: Dispatch<SetStateAction<boolean>>;
}

function toSaved(values: DraftValues, voiceDraft: boolean): SavedDraft {
  const skills = values.selectedSkillIds.flatMap((id) => {
    const skill = values.availableSkills.find((item) => item.id === id);
    return skill ? [skill] : [];
  });
  return {
    text: values.draft,
    model: values.model,
    skills,
    attachments: values.attachments,
    voiceNote: values.voiceNote,
    voiceDraft,
  };
}

/**
 * 每个作品下的每个对话各留一份草稿。切走时（换对话、换作品、进设置页卸载面板、折叠侧栏隐藏面板）
 * 存下文字、技能、附件和语音位置并清空输入框，切回来再原样还原，不会把 A 对话的半句话带进 B 对话。
 */
function useDraftMemory(opts: ComposerLifecycleOptions): void {
  const { workId, activeConversationId, composerInputRef, hasVoiceDraftRef } = opts;
  const { setModel, setDraft, setVoiceNote, setSelectedSkillIds, setAttachments } = opts;
  const { setCommandTrigger, setPlusOpen } = opts;
  // 清理函数在下一次提交里执行，读到的是上一次提交时的草稿，正好属于要离开的对话。
  const latest = useRef<DraftValues>(opts);
  const previous = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    latest.current = opts;
  });

  useLayoutEffect(() => {
    const key = draftKey(workId, activeConversationId);
    const input = composerInputRef.current;
    // 从无会话到同一作品的首条会话时，独立启动协作不能带走导演输入框里的草稿。
    const blank = draftKey(workId, undefined);
    const saved = takeDraft(key) ?? (previous.current === blank ? takeDraft(blank) : undefined);
    previous.current = key;
    if (saved) {
      input?.restore(saved.text, saved.skills, saved.model);
      setModel?.(saved.model);
      setDraft(saved.text);
      setSelectedSkillIds(saved.skills.map((skill) => skill.id));
      setAttachments([...saved.attachments]);
      setVoiceNote(saved.voiceNote);
      hasVoiceDraftRef.current = saved.voiceDraft;
      // 还原后的状态要到下次渲染才进 latest；若在此之前就被清理，也要存回刚还原的内容。
      latest.current = {
        ...latest.current,
        draft: saved.text,
        model: saved.model,
        selectedSkillIds: saved.skills.map((skill) => skill.id),
        availableSkills: [...saved.skills, ...latest.current.availableSkills],
        attachments: saved.attachments,
        voiceNote: saved.voiceNote,
      };
    }
    return () => {
      const leaving = latest.current;
      saveDraft(key, toSaved(leaving, hasVoiceDraftRef.current));
      // 输入框本来就空时不碰 DOM，面板卸载时也省掉一次无用的清空。
      if (leaving.draft || leaving.selectedSkillIds.length > 0) input?.clear();
      setDraft('');
      setModel?.(undefined);
      hasVoiceDraftRef.current = false;
      setVoiceNote(undefined);
      setSelectedSkillIds([]);
      setAttachments([]);
      setCommandTrigger(null);
      setPlusOpen(false);
    };
  }, [
    workId,
    activeConversationId,
    composerInputRef,
    hasVoiceDraftRef,
    setDraft,
    setModel,
    setVoiceNote,
    setSelectedSkillIds,
    setAttachments,
    setCommandTrigger,
    setPlusOpen,
  ]);
}

/** 按对话保存与还原草稿，并接住外部“引用给导演”的聚焦请求。 */
export function useComposerLifecycleEffects(opts: ComposerLifecycleOptions): void {
  const { composer, composerInputRef, setDraft } = opts;
  // 必须先还原草稿再追加建议文字：侧栏折叠时点的“引用给导演”要接在原草稿后面，而不是被还原覆盖。
  useDraftMemory(opts);

  const focusRequest = composer?.focusRequest ?? 0;
  const focusedRef = useRef(0);
  useLayoutEffect(() => {
    if (focusRequest === focusedRef.current) return;
    const text = composer?.takeSuggestions();
    if (text) setDraft((current) => (current.trim() ? current + '\n' + text : text));
    composerInputRef.current?.focus();
    focusedRef.current = focusRequest;
  }, [focusRequest, composer, composerInputRef, setDraft]);
}
