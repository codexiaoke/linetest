import type { RefObject } from 'react';
import { Link } from 'react-router';
import type { AuthorizedFolderSummary, WorkbenchSnapshot } from '@linetest/contracts';
import { userError, type Send } from '../../../shared/model';
import { Button } from '../../../shared/ui';
import { ModificationReviewBar } from '../cards/ModificationReviewBar';
import { PermissionDock } from '../cards/PermissionDock';
import { ComposerCommandPalette } from '../composer/ComposerCommandPalette';
import { ComposerPlusMenu } from '../composer/ComposerPlusMenu';
import type {
  ComposerCommandTrigger,
  ComposerSkillItem,
  MentionOption,
} from '../composer/composer-skills';
import { SkillGalleryPopover } from '../composer/SkillGalleryPopover';
import type { Card } from '../review/card-responses';
import { BUILTIN_DISCLOSURE } from '../settings/BuiltinDirectorSettings';
import type { ChatItemViewData } from '../stream/timeline-types';
import { modificationCards, reviewScope } from './panel-helpers';
import s from './ConversationComposer.module.css';

export type PermissionItem = Extract<ChatItemViewData, { kind: 'permission' }>;

export interface ComposerBannersProps {
  readonly viewStatus: WorkbenchSnapshot['view']['status'];
  readonly connection: WorkbenchSnapshot['session']['connection'];
  readonly missingKey: boolean;
  readonly needsDisclosure: boolean;
  readonly canReconnect: boolean;
  readonly currentReviewScope: string | undefined;
  readonly pendingCards: readonly Card[];
  readonly batchAccepting: boolean;
  readonly setBatchAccepting: (value: boolean) => void;
  readonly firstPermission: PermissionItem | undefined;
  readonly remainingPermissions: number;
  readonly permissionButtonRef: RefObject<HTMLButtonElement | null>;
  readonly onReconnect: () => void;
  readonly send: Send;
}

/** 底部输入停靠区上方的状态横幅（缺 Key、首次披露、断连重试、待审汇总条、权限确认停靠）。 */
export function ComposerBanners({
  viewStatus,
  connection,
  missingKey,
  needsDisclosure,
  canReconnect,
  currentReviewScope,
  pendingCards,
  batchAccepting,
  setBatchAccepting,
  firstPermission,
  remainingPermissions,
  permissionButtonRef,
  onReconnect,
  send,
}: ComposerBannersProps) {
  return (
    <>
      {missingKey ? (
        <div className={s.errorBanner}>
          未配置模型 Key <Link to="/settings/agent">前往设置</Link>
        </div>
      ) : (
        needsDisclosure && (
          <section className={s.disclosureCard} aria-label="首次使用 Linetest">
            <span>{BUILTIN_DISCLOSURE}</span>
            <Button onClick={() => void send({ type: 'accept_builtin_disclosure' })}>
              确认使用 Linetest
            </Button>
          </section>
        )
      )}
      {connection.status === 'failed' && (
        <div className={s.errorBanner} role="alert">
          <span>{userError(connection.message, '导演连接失败，请重试。')}</span>
          {canReconnect && (
            <Button size="xs" variant="subtle" onClick={onReconnect}>
              重试连接
            </Button>
          )}
        </div>
      )}
      {viewStatus !== 'empty' && (
        <ModificationReviewBar
          key={currentReviewScope}
          cards={pendingCards}
          send={send}
          accepting={batchAccepting}
          setAccepting={setBatchAccepting}
          readCardStatus={async (cardId) => {
            const latest = await window.linetest.getSnapshot();
            if (reviewScope(latest) === currentReviewScope) {
              return modificationCards(latest.session.messages).find(
                (card) => card.cardId === cardId,
              )?.status;
            }
          }}
        />
      )}
      {firstPermission && (
        <PermissionDock
          key={firstPermission.requestId}
          item={firstPermission}
          remaining={remainingPermissions}
          send={send}
          primaryRef={permissionButtonRef}
        />
      )}
    </>
  );
}

export interface ComposerPopoversProps {
  readonly plusOpen: boolean;
  readonly skillGalleryOpen: boolean;
  readonly commandTrigger: ComposerCommandTrigger | null;
  readonly authorizedFolders: readonly AuthorizedFolderSummary[];
  readonly availableSkills: readonly ComposerSkillItem[];
  readonly selectedSkillIds: readonly string[];
  readonly filteredSkills: readonly ComposerSkillItem[];
  readonly filteredMentions: readonly MentionOption[];
  readonly paletteIndex: number;
  readonly paletteLength: number;
  readonly headerAgentName: string;
  readonly setPlusOpen: (open: boolean) => void;
  readonly setSkillGalleryOpen: (open: boolean) => void;
  readonly setCommandTrigger: (trigger: ComposerCommandTrigger | null) => void;
  readonly setPaletteIndex: (updater: number | ((prev: number) => number)) => void;
  readonly onIntakeFiles: (input?: { paths?: string[]; mode?: 'files' | 'folder' }) => void;
  readonly onOpenTriggerFromPlus: (mode: 'skill' | 'mention') => void;
  readonly onSelectSkill: (skill: ComposerSkillItem) => void;
  readonly onSelectMention: (mention: MentionOption) => void;
  readonly send: Send;
}

/** 输入框上方弹出的加号菜单、技能图库与 `/` `@` 命令浮层。 */
export function ComposerPopovers({
  plusOpen,
  skillGalleryOpen,
  commandTrigger,
  authorizedFolders,
  availableSkills,
  selectedSkillIds,
  filteredSkills,
  filteredMentions,
  paletteIndex,
  paletteLength,
  headerAgentName,
  setPlusOpen,
  setSkillGalleryOpen,
  setCommandTrigger,
  setPaletteIndex,
  onIntakeFiles,
  onOpenTriggerFromPlus,
  onSelectSkill,
  onSelectMention,
  send,
}: ComposerPopoversProps) {
  return (
    <>
      {plusOpen && (
        <ComposerPlusMenu
          authorizedFolders={authorizedFolders}
          onPickFiles={() => onIntakeFiles({ mode: 'files' })}
          onPickFolder={() => onIntakeFiles({ mode: 'folder' })}
          onOpenSkills={() => onOpenTriggerFromPlus('skill')}
          onOpenSkillGallery={() => {
            setPlusOpen(false);
            setCommandTrigger(null);
            setSkillGalleryOpen(true);
          }}
          onOpenMentions={() => onOpenTriggerFromPlus('mention')}
          onRemoveFolder={(folderId) => {
            void send({ type: 'remove_authorized_folder', folderId });
          }}
        />
      )}
      {skillGalleryOpen && (
        <SkillGalleryPopover
          skills={availableSkills}
          selectedSkillIds={selectedSkillIds}
          acpAgentName={headerAgentName}
          onSelectSkill={onSelectSkill}
          onClose={() => setSkillGalleryOpen(false)}
        />
      )}
      {commandTrigger && (
        <ComposerCommandPalette
          mode={commandTrigger.mode}
          query={commandTrigger.query}
          skills={filteredSkills}
          selectedSkillIds={selectedSkillIds}
          acpAgentName={headerAgentName}
          mentions={filteredMentions}
          activeIndex={Math.min(paletteIndex, Math.max(0, paletteLength - 1))}
          onHoverIndex={setPaletteIndex}
          onSelectSkill={onSelectSkill}
          onSelectMention={onSelectMention}
        />
      )}
    </>
  );
}

/** 底部输入卡的发送 / 停止圆形主按钮。 */
export function ComposerSubmitButton({
  busy,
  previewOnly,
  canSend,
  send,
}: {
  busy: boolean;
  previewOnly: boolean;
  canSend: boolean;
  send: Send;
}) {
  if (busy) {
    return (
      <Button
        type="button"
        className={s.stopCircle}
        aria-label="停止生成"
        title="停止本轮生成"
        onClick={() => void send({ type: 'cancel_prompt' })}
      >
        <span className={s.stopSquare} aria-hidden="true" />
      </Button>
    );
  }
  return (
    <Button
      type="submit"
      className={s.sendCircle}
      aria-label={previewOnly ? '直接发给导演' : '发送'}
      title={previewOnly ? '直接发给导演，不添加批注' : '发送 (Enter)'}
      disabled={!canSend}
    >
      <svg width="15" height="15" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <path
          d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </Button>
  );
}
