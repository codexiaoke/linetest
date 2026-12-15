import { useState } from 'react';
import type { SpeechDriverKind, SpeechProfileSummary } from '@linetest/contracts';
import { Add01Icon } from '@hugeicons/core-free-icons';
import { isMacPlatform, type Send } from '../../shared/model';
import { Button, Icon } from '../../shared/ui';
import f from './SettingsForms.module.css';
import s from './SettingsPage.module.css';
import {
  DeleteSpeechProfileDialog,
  SpeechProfileEmptyState,
} from './speech/SpeechProfileEmptyState';
import { useSpeechProfilePreview } from './speech/useSpeechProfilePreview';
import { SpeechProfileCard } from './SpeechProfileCard';
import { SpeechProfileForm } from './SpeechProfileForm';

type ProfileAction =
  { type: 'new'; initialDriver?: SpeechDriverKind } | { type: 'edit' | 'delete'; id: string };

function SpeechProfileList({
  profiles,
  activeProfileId,
  preview,
  busy,
  onNew,
  onEdit,
  onDelete,
  onMakeDefault,
}: {
  profiles: readonly SpeechProfileSummary[];
  activeProfileId: string | null;
  preview: ReturnType<typeof useSpeechProfilePreview>;
  busy: boolean;
  onNew: () => void;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
  onMakeDefault: (id: string) => void;
}) {
  const defaultProfile = profiles.find((profile) => profile.id === activeProfileId);
  return (
    <>
      <div className={s.summaryRow}>
        <div className={f.sectionMeta}>
          {defaultProfile ? `当前默认：${defaultProfile.name}` : `共 ${profiles.length} 个配音`}
        </div>
        <Button size="md" variant="primary" disabled={busy} onClick={onNew}>
          <Icon icon={Add01Icon} size={15} />
          添加配音
        </Button>
      </div>
      {profiles.map((profile) => (
        <SpeechProfileCard
          key={profile.id}
          profile={profile}
          isDefault={profile.id === activeProfileId}
          preview={preview}
          busy={busy}
          onEdit={() => onEdit(profile.id)}
          onDelete={() => onDelete(profile.id)}
          onMakeDefault={() => onMakeDefault(profile.id)}
        />
      ))}
    </>
  );
}

function SpeechProfileModals({
  action,
  selected,
  busy,
  send,
  close,
  onConfirmDelete,
}: {
  action: ProfileAction | undefined;
  selected: SpeechProfileSummary | undefined;
  busy: boolean;
  send: Send;
  close: () => void;
  onConfirmDelete: (id: string) => void;
}) {
  if (action?.type === 'new' || (action?.type === 'edit' && selected)) {
    return (
      <SpeechProfileForm
        key={selected?.id ?? action.type}
        profile={selected}
        initialDriver={action.type === 'new' ? action.initialDriver : undefined}
        send={send}
        close={close}
      />
    );
  }
  if (action?.type === 'delete' && selected) {
    return (
      <DeleteSpeechProfileDialog
        profileName={selected.name}
        busy={busy}
        onCancel={close}
        onConfirm={() => onConfirmDelete(selected.id)}
      />
    );
  }
  return null;
}

/** 面向创作者的配音列表页，支持一键启用系统免费朗读与向导式新增云端配音。 */
export function SpeechProfileSettings({
  profiles,
  activeProfileId,
  migrationWarning,
  send,
}: {
  profiles: readonly SpeechProfileSummary[];
  activeProfileId: string | null;
  migrationWarning?: string | undefined;
  send: Send;
}) {
  const [action, setAction] = useState<ProfileAction>();
  const [busy, setBusy] = useState(false);
  const preview = useSpeechProfilePreview();
  const supportsSystemSay = isMacPlatform();
  const selected =
    action && action.type !== 'new'
      ? profiles.find((profile) => profile.id === action.id)
      : undefined;
  const close = () => setAction(undefined);

  async function updateProfile(
    type: 'delete_speech_profile' | 'set_active_speech_profile',
    profileId: string,
  ) {
    if (busy) return;
    setBusy(true);
    try {
      if (await send({ type, profileId })) {
        if (type === 'delete_speech_profile' && preview.state?.profileId === profileId) {
          preview.stop();
        }
        close();
      }
    } finally {
      setBusy(false);
    }
  }

  async function enableSystemVoice() {
    if (busy) return;
    setBusy(true);
    try {
      await send({
        type: 'save_speech_profile',
        profile: {
          id: crypto.randomUUID(),
          driver: 'system_say',
          name: '系统免费朗读',
          voice: 'Tingting',
          speed: 1,
          enabled: true,
        },
        preserveSecret: false,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={s.stack}>
      {migrationWarning && (
        <div role="alert" className={f.migrationWarning}>
          <strong>旧版配音配置迁移提示</strong>
          {migrationWarning}
        </div>
      )}
      {profiles.length > 0 ? (
        <SpeechProfileList
          profiles={profiles}
          activeProfileId={activeProfileId}
          preview={preview}
          busy={busy}
          onNew={() => setAction({ type: 'new' })}
          onEdit={(id) => setAction({ type: 'edit', id })}
          onDelete={(id) => setAction({ type: 'delete', id })}
          onMakeDefault={(id) => void updateProfile('set_active_speech_profile', id)}
        />
      ) : (
        <SpeechProfileEmptyState
          supportsSystemSay={supportsSystemSay}
          busy={busy}
          onEnableSystemVoice={() => void enableSystemVoice()}
          onConfigureCloud={() => setAction({ type: 'new', initialDriver: 'doubao_tts' })}
        />
      )}

      <SpeechProfileModals
        action={action}
        selected={selected}
        busy={busy}
        send={send}
        close={close}
        onConfirmDelete={(id) => void updateProfile('delete_speech_profile', id)}
      />
    </div>
  );
}
