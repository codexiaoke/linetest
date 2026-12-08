import { useState } from 'react';
import type { SpeechProfileSummary } from '@linetest/contracts';
import type { Send } from '../../shared/model';
import { Add01Icon, Mic01Icon } from '@hugeicons/core-free-icons';
import { Button, Dialog, Icon } from '../../shared/ui';
import { SpeechProfileCard } from './SpeechProfileCard';
import { SpeechProfileForm } from './SpeechProfileForm';
import { useSpeechProfilePreview } from './useSpeechProfilePreview';
import s from './SettingsPage.module.css';
import f from './SettingsForms.module.css';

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
  const defaultProfile = profiles.find((profile) => profile.id === activeProfileId);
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
      <div className={s.card}>
        <div className={s.summaryRow}>
          <div className={s.headingWithIcon}>
            <span className={s.iconTile}>
              <Icon icon={Mic01Icon} size={18} />
            </span>
            <div>
              <strong>已配置 {profiles.length} 项</strong>
              <p className={s.cardDesc}>
                {defaultProfile ? '默认语音 · ' + defaultProfile.name : '未设默认语音'}
              </p>
            </div>
          </div>
          <Button
            size="md"
            variant="primary"
            disabled={busy}
            onClick={() => setAction({ type: 'new' })}
          >
            <Icon icon={Add01Icon} size={15} />
            新建语音配置
          </Button>
        </div>
        <p className={s.cardDesc}>语音配置保存在本机 config.json，凭据不会进入作品目录。</p>
      </div>
      {!profiles.length && (
        <div className={s.card}>
          <p className={s.cardDesc}>暂无语音配置。</p>
        </div>
      )}
      {profiles.length > 0 && !preview.available && (
        <p className={s.cardDesc}>当前工作台未连接语音试听。</p>
      )}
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
          <div className={f.formActions}>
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
