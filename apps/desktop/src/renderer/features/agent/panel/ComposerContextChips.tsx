import { Attachment01Icon, Cancel01Icon } from '@hugeicons/core-free-icons';
import {
  MAX_PROMPT_REFERENCES,
  promptReferenceKey,
  type AuthorizedFolderSummary,
  type CanvasSelectionContext,
  type VoiceNoteTarget,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { WorkGuidePicker, Button, Icon } from '../../../shared/ui';
import { ComposerAttachmentStrip } from '../composer/ComposerAttachmentStrip';
import type { DraftAttachment } from '../composer/composer-skills';
import { ReferenceChips } from '../composer/ReferenceChips';
import type { useDirectorComposer } from '../composer/useDirectorComposer';
import { styleKitPrompt } from '../composer/director-presets';
import { VoiceButton, VoiceNoteChip } from '../composer/VoiceInput';
import { AgentModelPicker } from '../settings/AgentModelPicker';
import { AgentPermissionPicker } from '../settings/AgentPermissionPicker';
import { ContextUsage } from './extras/ContextUsage';
import { ComposerSubmitButton } from './ConversationComposerBanners';
import type { ConversationPanelState } from './useConversationPanelState';
import s from './ConversationComposer.module.css';

export interface ComposerContextChipsProps {
  readonly view: WorkbenchSnapshot['view'];
  readonly frame: number;
  readonly selection: CanvasSelectionContext | undefined;
  readonly clearSelection: () => void;
  readonly attachments: readonly DraftAttachment[];
  readonly authorizedFolders: readonly AuthorizedFolderSummary[];
  readonly convertingAttId: string | null;
  readonly composer: ReturnType<typeof useDirectorComposer> | undefined;
  readonly voiceNote: VoiceNoteTarget | undefined;
  readonly previewOnly: boolean;
  readonly composerNotice: string | null;
  readonly tooMany: boolean;
  readonly onRemoveAttachment: (id: string) => void;
  readonly onConvertImageToAsset: (att: Extract<DraftAttachment, { kind: 'image' }>) => void;
  readonly onOpenFolderMenu: () => void;
  readonly onClearVoiceNote: () => void;
}

function SelectionContextChip({
  selection,
  frame,
  onClear,
}: {
  selection: CanvasSelectionContext;
  frame: number;
  onClear: () => void;
}) {
  const frameIndex = selection.frameIndex ?? frame;
  const label = selection.elementLabel
    ? `元素「${selection.elementLabel}」 · F${frameIndex}`
    : `画布选区 · F${frameIndex} · ${selection.aspectRatio}`;
  return (
    <div className={s.contextChip} data-selected="true">
      {selection.image && (
        <img
          src={'data:' + selection.image.mimeType + ';base64,' + selection.image.data}
          alt="画布选区截图"
          className={s.contextThumb}
        />
      )}
      <span className={s.contextLabel}>{label}</span>
      <Button
        iconOnly
        className={s.contextClose}
        aria-label="移除画布上下文"
        title="移除画布上下文"
        onClick={onClear}
      >
        <Icon icon={Cancel01Icon} size={11} />
      </Button>
    </div>
  );
}

function ComposerNotices({
  previewOnly,
  composerNotice,
  tooMany,
}: Pick<ComposerContextChipsProps, 'previewOnly' | 'composerNotice' | 'tooMany'>) {
  return (
    <>
      {previewOnly && (
        <span className={s.composerNotice} role="status">
          这段还在待审修改里，先接受修改再留言，或直接发给导演。
        </span>
      )}
      {composerNotice && (
        <span className={s.composerNotice} role="status">
          {composerNotice}
        </span>
      )}
      {tooMany && (
        <span role="alert">每次最多引用 {MAX_PROMPT_REFERENCES} 项，请移除多余引用。</span>
      )}
    </>
  );
}

/** 输入框顶部的上下文标签区（画布选区、文稿、引用、语音锚点）及轻提示状态条。 */
export function ComposerContextChips({
  view,
  frame,
  selection,
  clearSelection,
  attachments,
  authorizedFolders,
  convertingAttId,
  composer,
  voiceNote,
  previewOnly,
  composerNotice,
  tooMany,
  onRemoveAttachment,
  onConvertImageToAsset,
  onOpenFolderMenu,
  onClearVoiceNote,
}: ComposerContextChipsProps) {
  const showVoiceChip = Boolean(!previewOnly && voiceNote && view.status !== 'empty');
  const showChips = Boolean(
    selection ||
    attachments.some((att) => att.kind === 'document') ||
    authorizedFolders.length > 0 ||
    composer?.references.length ||
    showVoiceChip,
  );

  const handleRemoveRef = (key: string) => {
    if (
      voiceNote &&
      'range' in voiceNote &&
      key === promptReferenceKey({ kind: 'range', range: voiceNote.range })
    ) {
      onClearVoiceNote();
    }
    composer?.remove(key);
  };

  return (
    <>
      {showChips && (
        <div className={s.composerChips}>
          {selection && (
            <SelectionContextChip
              selection={selection}
              frame={frame}
              onClear={() => {
                if (voiceNote && 'region' in voiceNote) onClearVoiceNote();
                clearSelection();
              }}
            />
          )}
          <ComposerAttachmentStrip
            section="chips"
            attachments={attachments}
            authorizedFolders={authorizedFolders}
            convertingId={convertingAttId}
            onRemoveAttachment={onRemoveAttachment}
            onConvertImageToAsset={onConvertImageToAsset}
            onOpenFolderMenu={onOpenFolderMenu}
          />
          {composer && (
            <ReferenceChips
              inline
              references={composer.references}
              selectedKeys={composer.selectedKeys}
              remove={handleRemoveRef}
            />
          )}
          {showVoiceChip && voiceNote && view.status !== 'empty' && (
            <VoiceNoteChip target={voiceNote} fps={view.work.fps} remove={onClearVoiceNote} />
          )}
        </div>
      )}
      <ComposerNotices
        previewOnly={previewOnly}
        composerNotice={composerNotice}
        tooMany={tooMany}
      />
    </>
  );
}

/** 输入卡底栏：加号附件入口、权限档位、模型切换、语音按钮与发送/停止按钮。 */
export function ComposerFooter({
  snapshot,
  send,
  capturing,
  composer,
  st,
}: {
  snapshot: WorkbenchSnapshot;
  send: Send;
  capturing: boolean;
  composer: ComposerContextChipsProps['composer'];
  st: ConversationPanelState;
}) {
  const { connection, configOptions, activeConversationId } = snapshot.session;
  return (
    <div className={s.composerFooter}>
      <div className={s.footerLeft}>
        <Button
          iconOnly
          className={s.attachBtn}
          disabled={snapshot.view.status === 'empty'}
          aria-label="添加素材、文件夹或选择技能"
          aria-expanded={st.plusOpen}
          title="添加素材、文稿、授权文件夹或技能"
          onClick={() => {
            st.setCommandTrigger(null);
            st.setPlusOpen((open) => !open);
          }}
        >
          <Icon icon={Attachment01Icon} size={16} />
        </Button>
        <WorkGuidePicker
          snapshot={snapshot}
          send={send}
          suggestStyle={composer ? (kit) => composer.api.suggest(styleKitPrompt(kit)) : undefined}
        />
        {snapshot.guideRequiresApproval ? (
          <small title="当前模板与本机模板库不一致，导演的修改需手动确认。">逐项确认</small>
        ) : (
          <AgentPermissionPicker mode={snapshot.agentPermissionMode} send={send} />
        )}
        <ContextUsage key={activeConversationId} snapshot={snapshot} busy={st.busy} send={send} />
      </div>
      <div className={s.footerActions}>
        <AgentModelPicker
          preferred={snapshot.preferredAgent}
          detected={snapshot.detectedAgents}
          agentConfigs={snapshot.agentConfigs}
          activeAgentId={connection.status === 'ready' ? connection.agentId : undefined}
          connectionStatus={connection.status}
          configOptions={configOptions}
          send={send}
        />
        <VoiceButton voice={st.voice} disabled={!st.workId || capturing} />
        {st.steering && (
          <Button type="submit" size="xs" className={s.steer} disabled={!st.canSteer}>
            插话
          </Button>
        )}
        <ComposerSubmitButton
          busy={st.busy}
          previewOnly={st.previewOnly}
          canSend={st.canSend}
          send={send}
        />
      </div>
    </div>
  );
}
