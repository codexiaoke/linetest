import type { SpeechProfileSummary } from '@linetest/contracts';
import { Badge, Button } from '../../shared/ui';
import { SPEECH_DRIVERS } from './speech-profile-fields';
import type { useSpeechProfilePreview } from './useSpeechProfilePreview';
import s from './SettingsPage.module.css';
import f from './SettingsForms.module.css';

/** 配置卡仅显示公开摘要，试听引用已保存的配置 ID。 */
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
  const status = preview.state?.profileId === profile.id ? preview.state.status : undefined;
  const playing = status === 'loading' || status === 'playing';

  const readiness = !profile.enabled ? 'off' : profile.configured ? 'ready' : 'incomplete';
  const readinessLabel = { off: '已停用', ready: '配置就绪', incomplete: '配置未完成' };

  return (
    <article className={s.card}>
      <div className={f.profileRow}>
        <div className={f.profileInfo}>
          <div className={s.cardHead}>
            <strong>{profile.name}</strong>
            {isDefault && <Badge tone="accent">当前默认</Badge>}
          </div>
          <div className={f.inlineItems}>
            <Badge>{SPEECH_DRIVERS[profile.driver].label}</Badge>
            {profile.supportsTimestamps && <Badge>支持词级时间戳</Badge>}
            <span className={f.readiness} data-state={readiness}>
              {readinessLabel[readiness]}
            </span>
          </div>
          <p className={s.cardDesc}>
            {[profile.voice, (profile.speed ?? 1) + '×'].filter(Boolean).join(' · ')}
          </p>
        </div>
        <div className={f.profileActions}>
          <Button
            size="sm"
            variant="subtle"
            disabled={
              !playing && (busy || !preview.available || !profile.enabled || !profile.configured)
            }
            onClick={() => (playing ? preview.stop() : void preview.play(profile.id))}
          >
            {playing ? '停止试听' : '试听一句'}
          </Button>
          {!isDefault && (
            <Button
              size="sm"
              disabled={busy || !profile.enabled || !profile.configured}
              onClick={onMakeDefault}
            >
              设为默认
            </Button>
          )}
          <Button size="sm" onClick={onEdit} disabled={busy}>
            编辑
          </Button>
          <Button size="sm" variant="danger" onClick={onDelete} disabled={busy}>
            删除
          </Button>
        </div>
      </div>
      {status === 'loading' && (
        <p className={s.cardDesc} role="status">
          正在准备试听…
        </p>
      )}
      {status === 'error' && (
        <p role="alert" className={f.formError}>
          试听失败，请检查语音配置和音频设备后重试。
        </p>
      )}
    </article>
  );
}
