import {
  useLayoutEffect,
  useRef,
  type MutableRefObject,
  type RefObject,
  type Dispatch,
  type SetStateAction,
} from 'react';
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
  readonly setAttachments: Dispatch<SetStateAction<DraftAttachment[]>>;
  readonly clearTransientUi: () => void;
  readonly cancelVoice: () => void;
  readonly scrollToBottom: (behavior?: ScrollBehavior) => void;
}

/** 纯附件或纯技能草稿也能单独发送，排队与普通发送使用相同的默认正文。 */
export function resolvePromptText(opts: UseConversationSubmitOptions, rawText: string): string {
  const trimmed = formatDirectorPrompt(rawText);
  if (trimmed) return trimmed;
  if (opts.attachments.length === 0 && opts.selectedSkillIds.length === 0) return '';
  return opts.attachments.length > 0 ? '请参考附带内容继续处理。' : '请按所选技能开始制作。';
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

function clearDraftState(opts: UseConversationSubmitOptions): void {
  opts.hasVoiceDraftRef.current = false;
  opts.composerInputRef.current?.clear();
  opts.setDraft('');
  opts.setVoiceNote(undefined);
  opts.setSelectedSkillIds([]);
  opts.setAttachments([]);
  opts.clearTransientUi();
  opts.cancelVoice();
}

function clearContext(opts: UseConversationSubmitOptions) {
  opts.composer?.sent();
  if (opts.selection) opts.clearSelection();
}

function restoreRejectedDraft(
  opts: UseConversationSubmitOptions,
  rawText: string,
  voiceDraft: boolean,
) {
  const editor = opts.composerInputRef.current;
  if (!editor || editor.isEmpty()) {
    const skills = opts.selectedSkillIds
      .map((id) => opts.availableSkills.find((item) => item.id === id))
      .filter((item): item is ComposerSkillItem => Boolean(item));
    // setDraft 会同步回传文字和内联技能，不能在 React 状态更新函数内改写编辑器。
    if (editor) editor.setDraft(rawText, skills);
    else opts.setDraft((current) => current || rawText);
    opts.hasVoiceDraftRef.current = voiceDraft;
    if (opts.selectedSkillIds.length) opts.setSelectedSkillIds([...opts.selectedSkillIds]);
    if (opts.voiceNote) opts.setVoiceNote(opts.voiceNote);
  }
  if (opts.attachments.length) {
    opts.setAttachments((current) => (current.length ? current : [...opts.attachments]));
  }
}

interface DraftSubmission {
  type: 'send_prompt' | 'queue_prompt' | 'steer_prompt';
  rawText: string;
  text: string;
}

function buildSendPayload(opts: UseConversationSubmitOptions, { type, text }: DraftSubmission) {
  if (type === 'steer_prompt') return { type, text };
  const references = opts.composer?.references;
  const voiceNote =
    opts.voiceNote && opts.previewOnly
      ? { ...opts.voiceNote, direct: true as const }
      : opts.voiceNote;
  return {
    type,
    text,
    ...(opts.selection ? { selection: opts.selection } : {}),
    ...(voiceNote ? { voiceNote } : {}),
    ...(references?.length ? { references: [...references] } : {}),
    ...(opts.selectedSkillIds.length ? { skills: [...opts.selectedSkillIds] } : {}),
    ...(opts.attachments.length ? { attachments: toWireAttachments(opts.attachments) } : {}),
  };
}

/** 普通发送和排队共用完整草稿；引导仅允许已经判定为纯文字的输入。 */
export async function sendDraft(
  opts: UseConversationSubmitOptions,
  draft: DraftSubmission,
  isCurrent: () => boolean,
) {
  const { type, rawText } = draft;
  const voiceDraft = opts.hasVoiceDraftRef.current;
  const payload = buildSendPayload(opts, draft);
  clearDraftState(opts);
  // 普通发送要等待整轮完成。排队则保留无法从输入框还原的选区和引用，直到确认接收。
  if (type === 'send_prompt') clearContext(opts);
  const sent = await opts.send(payload);
  if (!isCurrent()) return;
  if (sent) {
    if (type === 'queue_prompt') clearContext(opts);
    return;
  }
  if (type === 'send_prompt' && !(await promptWasRejected(opts.snapshot, voiceDraft))) return;
  if (isCurrent()) restoreRejectedDraft(opts, rawText, voiceDraft);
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
    const text = fromDraft ? resolvePromptText(opts, rawText) : formatDirectorPrompt(rawText);
    if (submittingRef.current || isSubmitBlocked(opts, fromDraft, text)) return;

    // 两次触发可能发生在同一次渲染提交前，直接在发 IPC 前关闭闸门。
    submittingRef.current = true;
    opts.setSending(true);
    opts.scrollToBottom('auto');
    try {
      if (fromDraft) {
        await sendDraft(
          opts,
          { type: 'send_prompt', rawText, text },
          () => current === scope.current,
        );
      } else {
        await opts.send({
          type: 'send_prompt',
          text,
          ...(assets?.length ? { references: assets } : {}),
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
