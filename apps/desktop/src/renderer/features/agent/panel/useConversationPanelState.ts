import { useCallback, useRef, useState } from 'react';
import {
  MAX_PROMPT_REFERENCES,
  type CanvasSelectionContext,
  type VoiceNoteTarget,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import type { ClipView, Send } from '../../../shared/model';
import type { ComposerCommandTrigger } from '../composer/composer-skills';
import type { InlineSkillInputHandle } from '../composer/InlineSkillInput';
import type { useDirectorComposer } from '../composer/useDirectorComposer';
import { useVoiceInput } from '../composer/useVoiceInput';
import { useCommandPickers } from './composer-keydown';
import {
  computePanelCapabilities,
  freezeVoiceTarget,
  isPreviewOnlyVoiceNote,
} from './panel-helpers';
import { useComposerFiles } from './useComposerFiles';
import { useConversationScroll } from './useConversationScroll';
import { useConversationSubmit } from './useConversationSubmit';
import {
  useComposerLifecycleEffects,
  useDerivedSessionState,
  useDismissPopovers,
} from './useDerivedSessionState';

export interface ConversationPanelStateInput {
  readonly composer?: ReturnType<typeof useDirectorComposer>;
  readonly snapshot: WorkbenchSnapshot;
  readonly send: Send;
  readonly clip?: ClipView | undefined;
  readonly selection: CanvasSelectionContext | undefined;
  readonly clearSelection: () => void;
  readonly capturing: boolean;
  readonly pauseForVoice?: () => boolean;
  readonly frame: number;
}

function useDraftControls() {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [batchAccepting, setBatchAccepting] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [skillGalleryOpen, setSkillGalleryOpen] = useState(false);
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([]);
  const [commandTrigger, setCommandTrigger] = useState<ComposerCommandTrigger | null>(null);
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [voiceNote, setVoiceNote] = useState<VoiceNoteTarget>();
  const composerInputRef = useRef<InlineSkillInputHandle>(null);
  const permissionButtonRef = useRef<HTMLButtonElement>(null);
  const plusWrapRef = useRef<HTMLDivElement>(null);
  const hasVoiceDraftRef = useRef(false);
  return {
    draft,
    setDraft,
    sending,
    setSending,
    batchAccepting,
    setBatchAccepting,
    plusOpen,
    setPlusOpen,
    skillGalleryOpen,
    setSkillGalleryOpen,
    selectedSkillIds,
    setSelectedSkillIds,
    commandTrigger,
    setCommandTrigger,
    paletteIndex,
    setPaletteIndex,
    voiceNote,
    setVoiceNote,
    composerInputRef,
    permissionButtonRef,
    plusWrapRef,
    hasVoiceDraftRef,
  };
}

type DraftControls = ReturnType<typeof useDraftControls>;

function useComposerBindings(
  input: ConversationPanelStateInput,
  ui: DraftControls,
  ctx: {
    workId: string | undefined;
    busy: boolean;
    previewOnly: boolean;
    tooMany: boolean;
    files: ReturnType<typeof useComposerFiles>;
    derived: ReturnType<typeof useDerivedSessionState>;
    voice: ReturnType<typeof useVoiceInput>;
    scroll: ReturnType<typeof useConversationScroll>;
  },
) {
  const { snapshot, send, composer, selection, clearSelection, capturing } = input;
  const { setAttachments, setComposerNotice } = ctx.files;
  const { setCommandTrigger, setPlusOpen } = ui;

  const submitPrompt = useConversationSubmit({
    snapshot,
    send,
    composer,
    selection,
    clearSelection,
    availableSkills: ctx.derived.availableSkills,
    selectedSkillIds: ui.selectedSkillIds,
    attachments: ctx.files.attachments,
    voiceNote: ui.voiceNote,
    previewOnly: ctx.previewOnly,
    tooMany: ctx.tooMany,
    voiceBusy: ctx.voice.busy,
    missingKey: ctx.derived.missingKey,
    needsDisclosure: ctx.derived.needsDisclosure,
    sending: ui.sending,
    setSending: ui.setSending,
    prompting: snapshot.session.prompting,
    capturing,
    hasVoiceDraftRef: ui.hasVoiceDraftRef,
    composerInputRef: ui.composerInputRef,
    setDraft: ui.setDraft,
    setVoiceNote: ui.setVoiceNote,
    setSelectedSkillIds: ui.setSelectedSkillIds,
    setAttachments,
    clearTransientUi: () => {
      setCommandTrigger(null);
      setPlusOpen(false);
    },
    cancelVoice: ctx.voice.cancel,
    scrollToBottom: ctx.scroll.scrollToBottom,
  });

  const pickers = useCommandPickers({
    draft: ui.draft,
    selectedSkillIds: ui.selectedSkillIds,
    commandTrigger: ui.commandTrigger,
    composer,
    composerInputRef: ui.composerInputRef,
    setComposerNotice,
    setCommandTrigger,
    setPlusOpen,
    setPaletteIndex: ui.setPaletteIndex,
  });

  return { submitPrompt, ...pickers };
}

function usePanelVoice(
  input: ConversationPanelStateInput,
  ui: DraftControls,
  workId: string | undefined,
  setAttachments: ReturnType<typeof useComposerFiles>['setAttachments'],
) {
  const { composer, snapshot, selection, pauseForVoice, frame } = input;
  const activeConversationId = snapshot.session.activeConversationId;
  const view = snapshot.view;
  useComposerLifecycleEffects({
    composer,
    workId,
    activeConversationId,
    composerInputRef: ui.composerInputRef,
    hasVoiceDraftRef: ui.hasVoiceDraftRef,
    setDraft: ui.setDraft,
    setVoiceNote: ui.setVoiceNote,
    setSelectedSkillIds: ui.setSelectedSkillIds,
    setAttachments,
    setCommandTrigger: ui.setCommandTrigger,
    setPlusOpen: ui.setPlusOpen,
  });
  return useVoiceInput({
    workId,
    conversationId: activeConversationId,
    recognition: snapshot.speechRecognition,
    freeze: () =>
      freezeVoiceTarget({
        workId,
        activeConversationId,
        view,
        selection,
        composer,
        frame,
        pauseForVoice,
      }),
    append: (text, target) => {
      ui.hasVoiceDraftRef.current = true;
      ui.setDraft((current) => (current.trim() ? current + '\n' + text : text));
      if (target) ui.setVoiceNote(target);
      ui.composerInputRef.current?.focus();
    },
  });
}

/** 汇总导演会话面板的全部状态、语音/拖拽/滚动 hooks 与输入交互回调。 */
export function useConversationPanelState(input: ConversationPanelStateInput) {
  const { composer, snapshot, clip } = input;
  const ui = useDraftControls();
  const { setPlusOpen, setSkillGalleryOpen, composerInputRef } = ui;
  const { messages, prompting } = snapshot.session;
  const view = snapshot.view;
  const workId = view.status === 'empty' ? undefined : view.work.metadata.id;
  const busy = ui.sending || prompting;

  const closePopovers = useCallback(() => {
    setPlusOpen(false);
    setSkillGalleryOpen(false);
  }, [setPlusOpen, setSkillGalleryOpen]);
  useDismissPopovers(ui.plusOpen || ui.skillGalleryOpen, ui.plusWrapRef, closePopovers);

  const focusInput = useCallback(() => composerInputRef.current?.focus(), [composerInputRef]);
  const files = useComposerFiles({
    viewStatus: view.status,
    composer,
    onClosePlus: () => setPlusOpen(false),
    onFocusInput: focusInput,
  });
  const derived = useDerivedSessionState(snapshot, busy, clip, ui.commandTrigger);
  const previewOnly = isPreviewOnlyVoiceNote(ui.voiceNote, view);
  const tooMany =
    (composer?.references.length ?? 0) + (ui.voiceNote ? 1 : 0) > MAX_PROMPT_REFERENCES;
  const voice = usePanelVoice(input, ui, workId, files.setAttachments);
  const scroll = useConversationScroll(messages, busy);
  const bindings = useComposerBindings(input, ui, {
    workId,
    busy,
    previewOnly,
    tooMany,
    files,
    derived,
    voice,
    scroll,
  });
  const capabilities = computePanelCapabilities({
    viewStatus: view.status,
    connectionStatus: snapshot.session.connection.status,
    busy,
    capturing: input.capturing,
    tooMany,
    voiceBusy: voice.busy,
    missingKey: derived.missingKey,
    needsDisclosure: derived.needsDisclosure,
    hasDraftPayload: Boolean(
      ui.draft.trim() || files.attachments.length > 0 || ui.selectedSkillIds.length > 0,
    ),
  });

  return {
    ...ui,
    busy,
    workId,
    files,
    derived,
    previewOnly,
    tooMany,
    voice,
    scroll,
    ...bindings,
    ...capabilities,
  };
}

export type ConversationPanelState = ReturnType<typeof useConversationPanelState>;
