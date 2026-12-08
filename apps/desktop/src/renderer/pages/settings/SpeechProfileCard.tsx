import type { SpeechProfileSummary } from '@linetest/contracts';
import { Badge, Button } from '../../shared/ui';
import { SPEECH_DRIVERS } from './speech-profile-fields';
import type { useSpeechProfilePreview } from './useSpeechProfilePreview';
import s from './SettingsPage.module.css';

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

  return (
    <article className={s.card}>
      <div className={s.cardHead}>
        <strong>{profile.name}</strong>
        {isDefault && <Badge tone="accent">默认</Badge>}
        {!profile.enabled && <Badge>已停用</Badge>}
        {profile.enabled && !profile.configured && <Badge tone="warning">配置未完成</Badge>}
        {profile.supportsTimestamps && <Badge>支持词级时间戳</Badge>}
      </div>
      <p className={s.cardDesc}>
        {[SPEECH_DRIVERS[profile.driver].label, profile.voice, (profile.speed ?? 1) + '×']
          .filter(Boolean)
          .join(' · ')}
      </p>
      <div className={s.speechActions}>
        <Button size="sm" onClick={onEdit} disabled={busy}>
          编辑
        </Button>
        <Button
          size="sm"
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
        <Button size="sm" variant="danger" onClick={onDelete} disabled={busy}>
          删除
        </Button>
        {status === 'loading' && <small role="status">正在准备试听…</small>}
      </div>
      {status === 'error' && (
        <p role="alert" className={s.speechError}>
          试听失败，请检查语音配置和音频设备后重试。
        </p>
      )}
    </article>
  );
}
