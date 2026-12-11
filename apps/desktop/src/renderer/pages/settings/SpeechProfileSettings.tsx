import { useState } from 'react';
import type { SpeechDriverKind, SpeechProfileSummary } from '@linetest/contracts';
import { isMacPlatform, type Send } from '../../shared/model';
import { Add01Icon, Mic01Icon } from '@hugeicons/core-free-icons';
import { Button, Dialog, Icon } from '../../shared/ui';
import { SpeechProfileCard } from './SpeechProfileCard';
import { SpeechProfileForm } from './SpeechProfileForm';
import { useSpeechProfilePreview } from './useSpeechProfilePreview';
import s from './SettingsPage.module.css';
import f from './SettingsForms.module.css';

type ProfileAction =
  { type: 'new'; initialDriver?: SpeechDriverKind } | { type: 'edit' | 'delete'; id: string };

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
        <>
          <div className={s.summaryRow}>
            <div className={f.sectionMeta}>
              {defaultProfile ? `当前默认：${defaultProfile.name}` : `共 ${profiles.length} 个配音`}
            </div>
            <Button
              size="md"
              variant="primary"
              disabled={busy}
              onClick={() => setAction({ type: 'new' })}
            >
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
              onEdit={() => setAction({ type: 'edit', id: profile.id })}
              onDelete={() => setAction({ type: 'delete', id: profile.id })}
              onMakeDefault={() => void updateProfile('set_active_speech_profile', profile.id)}
            />
          ))}
        </>
      ) : (
        <div className={`${s.card} ${f.emptyState}`}>
          <span className={s.iconTile}>
            <Icon icon={Mic01Icon} size={18} />
          </span>
          <strong>还没有配置配音</strong>
          <p className={s.cardDesc}>
            {supportsSystemSay
              ? '可以先一键启用系统免费朗读，或接入豆包、阿里百炼等云端音色。'
              : 'Windows 暂不支持 macOS 系统免费朗读，请接入豆包、阿里百炼等云端音色或本地 MCP 语音。'}
          </p>
          <div className={f.emptyActions}>
            {supportsSystemSay ? (
              <Button
                size="md"
                variant="primary"
                disabled={busy}
                onClick={() => void enableSystemVoice()}
              >
                一键启用系统免费朗读
              </Button>
            ) : (
              <Button
                size="md"
                variant="subtle"
                disabled
                title="系统免费朗读（macOS say）仅 macOS 可用"
              >
                系统免费朗读（仅 macOS 可用）
              </Button>
            )}
            <Button
              size="md"
              variant={supportsSystemSay ? 'subtle' : 'primary'}
              disabled={busy}
              onClick={() => setAction({ type: 'new', initialDriver: 'doubao_tts' })}
            >
              <Icon icon={Add01Icon} size={15} />
              配置云端配音
            </Button>
          </div>
        </div>
      )}

      {(action?.type === 'new' || (action?.type === 'edit' && selected)) && (
        <SpeechProfileForm
          key={selected?.id ?? action.type}
          profile={selected}
          initialDriver={action.type === 'new' ? action.initialDriver : undefined}
          send={send}
          close={close}
        />
      )}
      {action?.type === 'delete' && selected && (
        <Dialog title="删除配音" close={() => !busy && close()}>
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
              删除
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
