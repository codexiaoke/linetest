import { speechFailureMessage, type SpeechProfileSummary } from '@linetest/contracts';
import { isMacPlatform } from '../../shared/model';
import { Badge, Button } from '../../shared/ui';
import { SPEECH_DRIVERS } from './speech-profile-fields';
import type { useSpeechProfilePreview } from './speech/useSpeechProfilePreview';
import f from './SettingsForms.module.css';
import s from './SettingsPage.module.css';

type PreviewController = ReturnType<typeof useSpeechProfilePreview>;
type PreviewState = PreviewController['state'];

function profileSetupHint(driver: SpeechProfileSummary['driver']): string {
  if (driver === 'mcp_speech') return '待配置命令';
  if (driver === 'custom_http') return '待配置地址';
  return '待填写密钥';
}

function profileSubtitle(profile: SpeechProfileSummary): string {
  return [
    SPEECH_DRIVERS[profile.driver].label,
    profile.voice,
    profile.driver === 'mcp_speech' ? undefined : `${profile.speed ?? 1}×`,
  ]
    .filter(Boolean)
    .join(' · ');
}

function ProfileStatusBadges({
  profile,
  isDefault,
  macOnlyUnavailable,
}: {
  profile: SpeechProfileSummary;
  isDefault: boolean;
  macOnlyUnavailable: boolean;
}) {
  const needsSetup = !macOnlyUnavailable && profile.enabled && !profile.configured;
  return (
    <div className={s.cardHead}>
      <strong>{profile.name}</strong>
      {isDefault && <Badge tone="accent">默认</Badge>}
      {!profile.enabled && <Badge>已停用</Badge>}
      {macOnlyUnavailable && <Badge tone="warning">仅 macOS 可用</Badge>}
      {needsSetup && <Badge tone="warning">{profileSetupHint(profile.driver)}</Badge>}
    </div>
  );
}

function SpeechPreviewFeedback({
  driver,
  state,
}: {
  driver: SpeechProfileSummary['driver'];
  state: PreviewState;
}) {
  if (state?.status === 'loading') {
    return (
      <p className={s.cardDesc} role="status">
        正在生成试听…
      </p>
    );
  }
  if (state?.status !== 'error') return null;
  const message =
    state.reason === 'playback'
      ? '声音生成好了，但播放失败，请检查扬声器。'
      : speechFailureMessage(driver, state.reason);
  return (
    <p role="alert" className={f.formError}>
      {message}
    </p>
  );
}

/** 配音卡片仅展示公开摘要，试听经由已保存的配置 ID 触发。 */
export function SpeechProfileCard({
  profile,
  isDefault,
  preview,
  onEdit,
  onDelete,
  onMakeDefault,
  busy,
}: {
  profile: SpeechProfileSummary;
  isDefault: boolean;
  preview: PreviewController;
  onEdit: () => void;
  onDelete: () => void;
  onMakeDefault: () => void;
  busy: boolean;
}) {
  const state = preview.state?.profileId === profile.id ? preview.state : undefined;
  const playing = state?.status === 'loading' || state?.status === 'playing';
  const macOnlyUnavailable = profile.driver === 'system_say' && !isMacPlatform();
  const unusable = busy || macOnlyUnavailable || !profile.enabled || !profile.configured;

  return (
    <article className={s.card}>
      <div className={f.profileRow}>
        <div className={f.profileInfo}>
          <ProfileStatusBadges
            profile={profile}
            isDefault={isDefault}
            macOnlyUnavailable={macOnlyUnavailable}
          />
          <p className={s.cardDesc}>{profileSubtitle(profile)}</p>
        </div>
        <div className={f.profileActions}>
          <Button
            size="sm"
            variant="subtle"
            disabled={!playing && (unusable || !preview.available)}
            onClick={() => (playing ? preview.stop() : void preview.play(profile.id))}
          >
            {playing ? '停止' : '试听'}
          </Button>
          {!isDefault && (
            <Button size="sm" disabled={unusable} onClick={onMakeDefault}>
              设为默认
            </Button>
          )}
          <Button
            size="sm"
            onClick={() => {
              // 编辑这个配置前清除旧提示，并阻止旧站点的迟到响应覆盖新配置。
              if (state) preview.stop();
              onEdit();
            }}
            disabled={busy}
          >
            编辑
          </Button>
          <Button size="sm" variant="danger" onClick={onDelete} disabled={busy}>
            删除
          </Button>
        </div>
      </div>
      <SpeechPreviewFeedback driver={profile.driver} state={state} />
    </article>
  );
}
