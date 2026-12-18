import { WorkGuidePicker } from '../../../shared/ui';
import { useRef } from 'react';
import type { CanvasSelectionContext, WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { ComposerAttachmentStrip } from '../composer/ComposerAttachmentStrip';
import { DirectorStylePicker } from '../composer/DirectorActions';
import { InlineSkillInput } from '../composer/InlineSkillInput';
import type { useDirectorComposer } from '../composer/useDirectorComposer';
import { VoiceStatus } from '../composer/VoiceInput';
import { ComposerContextChips, ComposerFooter } from './ComposerContextChips';
import { ComposerBanners, ComposerPopovers } from './ConversationComposerBanners';
import { handleComposerKeyDown } from './composer-keydown';
import type { ConversationPanelState } from './useConversationPanelState';
import s from './ConversationComposer.module.css';

export interface ConversationComposerProps {
  readonly snapshot: WorkbenchSnapshot;
  readonly send: Send;
  readonly composer: ReturnType<typeof useDirectorComposer> | undefined;
  readonly selection: CanvasSelectionContext | undefined;
  readonly clearSelection: () => void;
  readonly frame: number;
  readonly focusedStudio: boolean;
  readonly capturing: boolean;
  readonly state: ConversationPanelState;
  readonly onReconnect: () => void;
}

function ComposerInputBox({
  viewStatus,
  capturing,
  paletteLength,
  st,
  onRequestSubmit,
}: {
  viewStatus: WorkbenchSnapshot['view']['status'];
  capturing: boolean;
  paletteLength: number;
  st: ConversationPanelState;
  onRequestSubmit: () => void;
}) {
  const placeholder =
    viewStatus === 'empty'
      ? '打开或新建作品后即可提问…'
      : st.blocked
        ? '请直接回答上方的澄清卡…'
        : st.steering
          ? '导演正在制作，输入补充要求将在当前步骤结束后送达…'
          : st.busy
            ? '导演在工作，可以先写下一句…'
            : '说说你想怎么改，按住空格说话，或拖入素材…';
  return (
    <InlineSkillInput
      ref={st.composerInputRef}
      autoFocus={st.derived.isEmptyWork}
      ariaLabel="智能体指令"
      placeholder={placeholder}
      value={st.draft}
      disabled={viewStatus === 'empty'}
      onChange={({ text, skillIds, trigger }) => {
        st.setDraft(text);
        st.setSelectedSkillIds([...skillIds]);
        st.setCommandTrigger(trigger);
        st.setPaletteIndex(0);
        if (!text.trim()) {
          st.hasVoiceDraftRef.current = false;
          st.setVoiceNote(undefined);
        }
      }}
      onPasteImages={st.files.handlePasteImages}
      onKeyUp={(e) => {
        if (e.key === ' ') st.voice.release('keyboard');
      }}
      onBlur={() => {
        st.voice.release('keyboard', true);
        st.setCommandTrigger(null);
      }}
      onKeyDown={(e) =>
        handleComposerKeyDown(e, {
          commandTrigger: st.commandTrigger,
          paletteLength,
          paletteIndex: st.paletteIndex,
          filteredSkills: st.derived.filteredSkills,
          filteredMentions: st.derived.filteredMentions,
          isEmptyInput: Boolean(st.composerInputRef.current?.isEmpty()),
          capturing,
          busy: st.busy && !st.canSteer,
          setPaletteIndex: st.setPaletteIndex,
          closePalette: () => st.setCommandTrigger(null),
          onSelectSkill: st.handleSelectSkill,
          onSelectMention: st.handleSelectMention,
          onVoiceKeyDown: st.voice.keyDown,
          onRequestSubmit,
        })
      }
    />
  );
}

/** 底部输入停靠区：状态横幅、命令浮层与圆角悬浮输入卡。 */
export function ConversationComposer({
  snapshot,
  send,
  composer,
  selection,
  clearSelection,
  frame,
  focusedStudio,
  capturing,
  state: st,
  onReconnect,
}: ConversationComposerProps) {
  const view = snapshot.view;
  const authorizedFolders = snapshot.authorizedFolders ?? [];
  const composerForm = useRef<HTMLFormElement>(null);
  const paletteLength =
    st.commandTrigger?.mode === 'skill'
      ? st.derived.filteredSkills.length
      : st.commandTrigger?.mode === 'mention'
        ? st.derived.filteredMentions.length
        : 0;
  const removeAttachment = (id: string) =>
    st.files.setAttachments((prev) => prev.filter((item) => item.id !== id));

  return (
    <div className={s.composerDock} data-focused-studio={focusedStudio || undefined}>
      <ComposerBanners
        viewStatus={view.status}
        connection={snapshot.session.connection}
        missingKey={st.derived.missingKey}
        needsDisclosure={st.derived.needsDisclosure}
        canReconnect={st.canReconnect}
        currentReviewScope={st.derived.currentReviewScope}
        pendingCards={st.derived.pendingCards}
        batchAccepting={st.batchAccepting}
        setBatchAccepting={st.setBatchAccepting}
        firstPermission={st.derived.pendingPermissions[0]}
        remainingPermissions={Math.max(0, st.derived.pendingPermissions.length - 1)}
        permissionButtonRef={st.permissionButtonRef}
        onReconnect={onReconnect}
        send={send}
      />
      {st.blocked && (
        <span role="status" className={s.queue}>
          请直接回答上方的澄清卡，导演会接着做。
        </span>
      )}
      {st.steering && !st.textOnly && (
        <span role="status" className={s.queue}>
          插话仅支持文字。附件、技能或语音批注可在本轮结束后发送。
        </span>
      )}
      {st.derived.headerAgentId === 'builtin' && !!snapshot.session.queuedSteerCount && (
        <span role="status" className={s.queue}>
          已有 {snapshot.session.queuedSteerCount} 条补充指令排队，将在当前步骤结束后送达
        </span>
      )}
      <div className={s.composerShell} ref={st.plusWrapRef}>
        <ComposerPopovers
          plusOpen={st.plusOpen}
          skillGalleryOpen={st.skillGalleryOpen}
          commandTrigger={st.commandTrigger}
          authorizedFolders={authorizedFolders}
          availableSkills={st.derived.availableSkills}
          selectedSkillIds={st.selectedSkillIds}
          filteredSkills={st.derived.filteredSkills}
          filteredMentions={st.derived.filteredMentions}
          paletteIndex={st.paletteIndex}
          paletteLength={paletteLength}
          headerAgentName={st.derived.headerAgentName}
          setPlusOpen={st.setPlusOpen}
          setSkillGalleryOpen={st.setSkillGalleryOpen}
          setCommandTrigger={st.setCommandTrigger}
          setPaletteIndex={st.setPaletteIndex}
          onIntakeFiles={(input) => void st.files.intakeFiles(input)}
          onOpenTriggerFromPlus={st.openTriggerFromPlus}
          onSelectSkill={st.handleSelectSkill}
          onSelectMention={st.handleSelectMention}
          send={send}
        />
        <form
          ref={composerForm}
          className={s.composerCard}
          onSubmit={(e) => {
            e.preventDefault();
            if (st.busy) void st.steer();
            else void st.submitPrompt(st.draft, 'draft');
          }}
        >
          <ComposerAttachmentStrip
            section="images"
            attachments={st.files.attachments}
            authorizedFolders={authorizedFolders}
            convertingId={st.files.convertingAttId}
            onRemoveAttachment={removeAttachment}
            onConvertImageToAsset={(att) => void st.files.handleConvertImageToAsset(att)}
            onOpenFolderMenu={() => st.setPlusOpen(true)}
          />
          <ComposerContextChips
            view={view}
            frame={frame}
            selection={selection}
            clearSelection={clearSelection}
            attachments={st.files.attachments}
            authorizedFolders={authorizedFolders}
            convertingAttId={st.files.convertingAttId}
            composer={composer}
            voiceNote={st.voiceNote}
            previewOnly={st.previewOnly}
            composerNotice={st.files.composerNotice}
            tooMany={st.tooMany}
            onRemoveAttachment={removeAttachment}
            onConvertImageToAsset={(att) => void st.files.handleConvertImageToAsset(att)}
            onOpenFolderMenu={() => st.setPlusOpen(true)}
            onClearVoiceNote={() => st.setVoiceNote(undefined)}
          />
          <div className={s.preferences}>
            <WorkGuidePicker snapshot={snapshot} send={send} />
            {composer && (
              <DirectorStylePicker
                styleKits={snapshot.templates.styleKits}
                suggest={composer.api.suggest}
              />
            )}
          </div>
          <ComposerInputBox
            viewStatus={view.status}
            capturing={capturing}
            paletteLength={paletteLength}
            st={st}
            onRequestSubmit={() => composerForm.current?.requestSubmit()}
          />
          <VoiceStatus voice={st.voice} />
          <ComposerFooter snapshot={snapshot} send={send} capturing={capturing} st={st} />
        </form>
      </div>
    </div>
  );
}
