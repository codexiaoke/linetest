import { useLayoutEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import type {
  CanvasSelectionContext,
  PromptAttachment,
  PromptReference,
  VoiceNoteTarget,
  WorkbenchSnapshot,
} from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import type { ComposerSkillItem, DraftAttachment } from '../composer/composer-skills';
import { formatDirectorPrompt } from '../composer/director-presets';
import type { InlineSkillInputHandle } from '../composer/InlineSkillInput';
import type { useDirectorComposer } from '../composer/useDirectorComposer';
import { promptWasRejected } from './panel-helpers';

export interface UseConversationSubmitOptions {
  readonly snapshot: WorkbenchSnapshot;
  readonly send: Send;
  readonly composer: ReturnType<typeof useDirectorComposer> | undefined;
  readonly selection: CanvasSelectionContext | undefined;
  readonly clearSelection: () => void;
  readonly availableSkills: readonly ComposerSkillItem[];
  readonly selectedSkillIds: readonly string[];
  readonly attachments: readonly DraftAttachment[];
  readonly voiceNote: VoiceNoteTarget | undefined;
  readonly previewOnly: boolean;
  readonly tooMany: boolean;
  readonly voiceBusy: boolean;
  readonly missingKey: boolean;
  readonly needsDisclosure: boolean;
  readonly sending: boolean;
  readonly setSending: (sending: boolean) => void;
  readonly prompting: boolean;
  readonly capturing: boolean;
  readonly hasVoiceDraftRef: MutableRefObject<boolean>;
  readonly composerInputRef: RefObject<InlineSkillInputHandle | null>;
  readonly setDraft: (updater: string | ((current: string) => string)) => void;
  readonly setVoiceNote: (note: VoiceNoteTarget | undefined) => void;
  readonly setSelectedSkillIds: (ids: string[]) => void;
  readonly setAttachments: (atts: DraftAttachment[]) => void;
  readonly clearTransientUi: () => void;
  readonly cancelVoice: () => void;
  readonly scrollToBottom: (behavior?: ScrollBehavior) => void;
}

function resolvePromptText(
  rawText: string,
  fromDraft: boolean,
  draftAttachments: readonly DraftAttachment[],
  draftSkills: readonly string[],
): string {
  const trimmed = formatDirectorPrompt(rawText);
  if (trimmed) return trimmed;
  if (!fromDraft || (draftAttachments.length === 0 && draftSkills.length === 0)) return '';
  return draftAttachments.length > 0 ? '请参考附带内容继续处理。' : '请按所选技能开始制作。';
}

function toWireAttachments(draftAttachments: readonly DraftAttachment[]): PromptAttachment[] {
  return draftAttachments.map((att) =>
    att.kind === 'image'
      ? { kind: 'image', name: att.name, mimeType: att.mimeType, data: att.data }
      : {
          kind: 'document',
          name: att.name,
          text: att.text,
          ...(att.bytes !== undefined ? { bytes: att.bytes } : {}),
        },
  );
}

function isSubmitBlocked(opts: UseConversationSubmitOptions, fromDraft: boolean, text: string) {
  return (
    (fromDraft && opts.tooMany) ||
    opts.voiceBusy ||
    opts.missingKey ||
    opts.needsDisclosure ||
    !text ||
    opts.sending ||
    opts.prompting ||
    opts.capturing ||
    opts.snapshot.view.status === 'empty'
  );
}

function clearDraftState(
  opts: UseConversationSubmitOptions,
  ctx: CanvasSelectionContext | undefined,
): void {
  opts.hasVoiceDraftRef.current = false;
  opts.composerInputRef.current?.clear();
  opts.setDraft('');
  opts.setVoiceNote(undefined);
  opts.setSelectedSkillIds([]);
  opts.setAttachments([]);
  opts.clearTransientUi();
  opts.cancelVoice();
  opts.composer?.sent();
  if (ctx) opts.clearSelection();
}

function restoreRejectedDraft(
  opts: UseConversationSubmitOptions,
  saved: {
    rawText: string;
    voiceDraft: boolean;
    draftSkills: string[];
    draftAttachments: DraftAttachment[];
    savedVoiceNote: VoiceNoteTarget | undefined;
  },
): void {
  let restored = false;
  opts.setDraft((current) => {
    if (current) return current;
    restored = true;
    const restoreSkills = saved.draftSkills
      .map((id) => opts.availableSkills.find((item) => item.id === id))
      .filter((item): item is ComposerSkillItem => Boolean(item));
    opts.composerInputRef.current?.setDraft(saved.rawText, restoreSkills);
    return saved.rawText;
  });
  if (restored) {
    opts.hasVoiceDraftRef.current = saved.voiceDraft;
    if (saved.draftSkills.length) opts.setSelectedSkillIds(saved.draftSkills);
    if (saved.savedVoiceNote) opts.setVoiceNote(saved.savedVoiceNote);
  }
  if (saved.draftAttachments.length) opts.setAttachments(saved.draftAttachments);
}

function buildSendPayload(input: {
  text: string;
  fromDraft: boolean;
  ctx: CanvasSelectionContext | undefined;
  savedVoiceNote: VoiceNoteTarget | undefined;
  previewOnly: boolean;
  references: readonly PromptReference[] | undefined;
  draftSkills: readonly string[];
  wireAttachments: readonly PromptAttachment[];
}) {
  const voiceNote =
    input.fromDraft && input.savedVoiceNote
      ? input.previewOnly
        ? { ...input.savedVoiceNote, direct: true as const }
        : input.savedVoiceNote
      : undefined;
  return {
    type: 'send_prompt' as const,
    text: input.text,
    ...(input.ctx ? { selection: input.ctx } : {}),
    ...(voiceNote ? { voiceNote } : {}),
    ...(input.references?.length ? { references: [...input.references] } : {}),
    ...(input.draftSkills.length ? { skills: [...input.draftSkills] } : {}),
    ...(input.wireAttachments.length ? { attachments: [...input.wireAttachments] } : {}),
  };
}

/** 管理指令提交防抖闸门、附件编码、草稿清空及拒收时的草稿回滚。 */
export function useConversationSubmit(opts: UseConversationSubmitOptions) {
  const submittingRef = useRef(false);
  const scope = useRef(0);
  const { setSending } = opts;
  useLayoutEffect(
    () => () => {
      // 旧回合的 IPC 可能直到制作结束才返回，不得阻塞新对话或把旧草稿写回新窗口。
      scope.current++;
      submittingRef.current = false;
      setSending(false);
    },
    [opts.snapshot.session.activeConversationId, setSending],
  );

  return async function submitPrompt(
    rawText: string,
    source: 'draft' | 'shortcut',
    assets?: PromptReference[],
  ) {
    const fromDraft = source === 'draft';
    const current = scope.current;
    const draftSkills = fromDraft ? [...opts.selectedSkillIds] : [];
    const draftAttachments = fromDraft ? [...opts.attachments] : [];
    const text = resolvePromptText(rawText, fromDraft, draftAttachments, draftSkills);
    if (submittingRef.current || isSubmitBlocked(opts, fromDraft, text)) return;

    // 两次触发可能发生在同一次渲染提交前，直接在发 IPC 前关闭闸门。
    submittingRef.current = true;
    const ctx = fromDraft ? opts.selection : undefined;
    const voiceDraft = opts.hasVoiceDraftRef.current;
    const savedVoiceNote = opts.voiceNote;
    const wireAttachments = toWireAttachments(draftAttachments);
    opts.setSending(true);
    opts.scrollToBottom('auto');
    try {
      const references = fromDraft ? opts.composer?.references : assets;
      if (fromDraft) clearDraftState(opts, ctx);
      const sent = await opts.send(
        buildSendPayload({
          text,
          fromDraft,
          ctx,
          savedVoiceNote,
          previewOnly: opts.previewOnly,
          references,
          draftSkills,
          wireAttachments,
        }),
      );
      if (
        !sent &&
        fromDraft &&
        (await promptWasRejected(opts.snapshot, voiceDraft)) &&
        current === scope.current
      ) {
        restoreRejectedDraft(opts, {
          rawText,
          voiceDraft,
          draftSkills,
          draftAttachments,
          savedVoiceNote,
        });
      }
    } finally {
      if (current === scope.current) {
        submittingRef.current = false;
        opts.setSending(false);
      }
    }
  };
}
