import { act, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import type { VoiceNoteTarget } from '@linetest/contracts';
import { installReactDomShim, restoreReactDomShim } from '../../../shared/testing/mini-dom';
import type {
  ComposerCommandTrigger,
  ComposerSkillItem,
  DraftAttachment,
} from '../composer/composer-skills';
import type { InlineSkillInputHandle } from '../composer/InlineSkillInput';
import { clearSavedDrafts } from '../panel/extras/draft-memory';
import { useComposerLifecycleEffects } from '../panel/extras/useComposerLifecycle';

const skill: ComposerSkillItem = {
  id: 'skill:explainer',
  label: '讲解',
  slug: 'explainer',
  description: '讲解片',
  category: 'genre',
};
const attachment: DraftAttachment = {
  id: 'doc',
  kind: 'document',
  name: '稿.txt',
  text: '文稿',
  bytes: 6,
};
const voiceNote: VoiceNoteTarget = { workId: 'w1', conversationId: 'a', frameIndex: 12 };

interface Exposed {
  draft: string;
  skills: string[];
  attachments: DraftAttachment[];
  voiceNote: VoiceNoteTarget | undefined;
  voiceDraft: boolean;
  type: (text: string, skills?: string[]) => void;
  setAttachments: (next: DraftAttachment[]) => void;
  setVoiceNote: (next: VoiceNoteTarget | undefined) => void;
  markVoice: () => void;
}

const exposed = {} as Exposed;

function Harness({ workId, conversationId }: { workId: string; conversationId: string }) {
  const [draft, setDraft] = useState('');
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([]);
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  const [voice, setVoiceNote] = useState<VoiceNoteTarget>();
  const [, setCommandTrigger] = useState<ComposerCommandTrigger | null>(null);
  const [, setPlusOpen] = useState(false);
  const hasVoiceDraftRef = useRef(false);
  // 模拟输入框：清空会经 onChange 回写；还原只改 DOM，草稿状态由 hook 自己写回。
  const handle = {
    restore: () => undefined,
    clear: () => {
      setDraft('');
      setSelectedSkillIds([]);
    },
    focus: () => undefined,
  } as Pick<InlineSkillInputHandle, 'restore' | 'clear' | 'focus'>;
  const composerInputRef = useRef(handle as InlineSkillInputHandle);
  useComposerLifecycleEffects({
    composer: undefined,
    workId,
    activeConversationId: conversationId,
    composerInputRef,
    hasVoiceDraftRef,
    draft,
    selectedSkillIds,
    availableSkills: [skill],
    attachments,
    voiceNote: voice,
    setDraft,
    setVoiceNote,
    setSelectedSkillIds,
    setAttachments,
    setCommandTrigger,
    setPlusOpen,
  });
  Object.assign(exposed, {
    draft,
    skills: selectedSkillIds,
    attachments,
    voiceNote: voice,
    voiceDraft: hasVoiceDraftRef.current,
    type: (text: string, skills: string[] = []) => {
      setDraft(text);
      setSelectedSkillIds(skills);
    },
    setAttachments,
    setVoiceNote,
    markVoice: () => {
      hasVoiceDraftRef.current = true;
    },
  });
  return null;
}

afterEach(() => {
  clearSavedDrafts();
  restoreReactDomShim();
});

function mount() {
  const { container } = installReactDomShim();
  const root = createRoot(container);
  const show = (workId: string, conversationId: string) =>
    act(() => root.render(<Harness workId={workId} conversationId={conversationId} />));
  return { root, show };
}

it('每个对话各留一份草稿：切走清空，切回原样还原文字、技能、附件和语音位置', async () => {
  const { root, show } = mount();
  await show('w1', 'a');
  await act(() => {
    exposed.type('片头换成深蓝', [skill.id]);
    exposed.setAttachments([attachment]);
    exposed.setVoiceNote(voiceNote);
    exposed.markVoice();
  });

  await show('w1', 'b');
  expect(exposed).toMatchObject({ draft: '', skills: [], attachments: [], voiceNote: undefined });
  await act(() => exposed.type('B 对话的半句话'));

  await show('w1', 'a');
  expect(exposed).toMatchObject({
    draft: '片头换成深蓝',
    skills: [skill.id],
    attachments: [attachment],
    voiceNote,
    voiceDraft: true,
  });

  await show('w1', 'b');
  expect(exposed.draft).toBe('B 对话的半句话');
  await act(() => root.unmount());
});

it('面板卸载（进设置页、换作品）后重新挂载仍能找回；发出后清空的草稿不会回来', async () => {
  const first = mount();
  await first.show('w1', 'a');
  await act(() => exposed.type('结尾加一句口号'));
  await act(() => first.root.unmount());

  const second = mount();
  await second.show('w2', 'a');
  expect(exposed.draft).toBe('');
  await second.show('w1', 'a');
  expect(exposed.draft).toBe('结尾加一句口号');

  // 发送成功后输入框被清空，再切走切回不应冒出旧内容。
  await act(() => exposed.type(''));
  await second.show('w1', 'b');
  await second.show('w1', 'a');
  expect(exposed.draft).toBe('');
  await act(() => second.root.unmount());
});
