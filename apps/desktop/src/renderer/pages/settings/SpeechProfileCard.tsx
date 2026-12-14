import { speechFailureMessage, type SpeechProfileSummary } from '@linetest/contracts';
import { isMacPlatform } from '../../shared/model';
import { Badge, Button } from '../../shared/ui';
import { SPEECH_DRIVERS } from './speech-profile-fields';
import type { useSpeechProfilePreview } from './useSpeechProfilePreview';
import s from './SettingsPage.module.css';
import f from './SettingsForms.module.css';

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
  preview: ReturnType<typeof useSpeechProfilePreview>;
  onEdit: () => void;
  onDelete: () => void;
  onMakeDefault: () => void;
  busy: boolean;
}) {
  const state = preview.state?.profileId === profile.id ? preview.state : undefined;
  const status = state?.status;
  const playing = status === 'loading' || status === 'playing';
  const macOnlyUnavailable = profile.driver === 'system_say' && !isMacPlatform();
  const needsSetup = !macOnlyUnavailable && profile.enabled && !profile.configured;
  const setupHint =
    profile.driver === 'mcp_speech'
      ? '待配置命令'
      : profile.driver === 'custom_http'
        ? '待配置地址'
        : '待填写密钥';
  const subtitle = [
    SPEECH_DRIVERS[profile.driver].label,
    profile.voice,
    profile.driver === 'mcp_speech' ? undefined : `${profile.speed ?? 1}×`,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <article className={s.card}>
      <div className={f.profileRow}>
        <div className={f.profileInfo}>
          <div className={s.cardHead}>
            <strong>{profile.name}</strong>
            {isDefault && <Badge tone="accent">默认</Badge>}
            {!profile.enabled && <Badge>已停用</Badge>}
            {macOnlyUnavailable && <Badge tone="warning">仅 macOS 可用</Badge>}
            {needsSetup && <Badge tone="warning">{setupHint}</Badge>}
          </div>
          <p className={s.cardDesc}>{subtitle}</p>
        </div>
        <div className={f.profileActions}>
          <Button
            size="sm"
            variant="subtle"
            disabled={
              !playing &&
              (busy ||
                macOnlyUnavailable ||
                !preview.available ||
                !profile.enabled ||
                !profile.configured)
            }
            onClick={() => (playing ? preview.stop() : void preview.play(profile.id))}
          >
            {playing ? '停止' : '试听'}
          </Button>
          {!isDefault && (
            <Button
              size="sm"
              disabled={busy || macOnlyUnavailable || !profile.enabled || !profile.configured}
              onClick={onMakeDefault}
            >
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
      {status === 'loading' && (
        <p className={s.cardDesc} role="status">
          正在生成试听…
        </p>
      )}
      {state?.status === 'error' && (
        <p role="alert" className={f.formError}>
          {state.reason === 'playback'
            ? '声音生成好了，但播放失败，请检查扬声器。'
            : speechFailureMessage(profile.driver, state.reason)}
        </p>
      )}
    </article>
  );
}
