import { useState } from 'react';
import type { SpeechProfileSummary } from '@linetest/contracts';
import type { Send } from '../../shared/model';
import { Button, Dialog } from '../../shared/ui';
import { SpeechProfileCard } from './SpeechProfileCard';
import { SpeechProfileForm } from './SpeechProfileForm';
import { useSpeechProfilePreview } from './useSpeechProfilePreview';
import s from './SettingsPage.module.css';

type ProfileAction = { type: 'new' } | { type: 'edit' | 'delete'; id: string };

/** 管理本机语音配置，以宿主推送的新摘要刷新列表。 */
export function SpeechProfileSettings({
  profiles,
  activeProfileId,
  send,
}: {
  profiles: readonly SpeechProfileSummary[];
  activeProfileId: string | null;
  send: Send;
}) {
  const [action, setAction] = useState<ProfileAction>();
  const [busy, setBusy] = useState(false);
  const preview = useSpeechProfilePreview();
  const selected =
    action?.type === 'edit' || action?.type === 'delete'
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
        if (type === 'delete_speech_profile' && preview.state?.profileId === profileId)
          preview.stop();
        close();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={s.stack}>
      <div className={s.speechActions}>
        <Button
          size="sm"
          variant="primary"
          disabled={busy}
          onClick={() => setAction({ type: 'new' })}
        >
          新建语音配置
        </Button>
        {!preview.available && <small>当前工作台未连接语音试听。</small>}
      </div>
      {!profiles.length && <p className={s.cardDesc}>暂无语音配置。</p>}
      {profiles.map((profile) => (
        <SpeechProfileCard
          key={profile.id}
          profile={profile}
          isDefault={profile.id === activeProfileId}
          preview={preview}
          busy={busy}
          onEdit={() => setAction({ type: 'edit', id: profile.id })}
          onDelete={() => setAction({ type: 'delete', id: profile.id })}
          onMakeDefault={() => void updateProfile('set_active_speech_profile', profile.id)}
        />
      ))}
      {(action?.type === 'new' || (action?.type === 'edit' && selected)) && (
        <SpeechProfileForm
          key={selected?.id ?? 'new'}
          profile={selected}
          send={send}
          close={close}
        />
      )}
      {action?.type === 'delete' && selected && (
        <Dialog title="删除语音配置" close={() => !busy && close()}>
          <p>确定删除「{selected.name}」？</p>
          <div className={s.pluginFormFoot}>
            <Button disabled={busy} onClick={close}>
              取消
            </Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => void updateProfile('delete_speech_profile', selected.id)}
            >
              删除配置
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
