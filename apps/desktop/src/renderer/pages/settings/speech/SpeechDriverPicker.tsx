import type { SpeechDriverKind } from '@linetest/contracts';
import { Badge, Button } from '../../../shared/ui';
import f from '../SettingsForms.module.css';
import { DEVELOPER_DRIVERS, RECOMMENDED_DRIVERS, SPEECH_DRIVERS } from './speech-driver-catalog';

/** 配音配置表单底部的校验错误与保存/取消操作区。 */
export function SpeechProfileFormFooter({
  error,
  saving,
  close,
}: {
  error: string;
  saving: boolean;
  close: () => void;
}) {
  return (
    <>
      {error && (
        <p role="alert" className={f.formError}>
          {error}
        </p>
      )}
      <div className={f.formActions}>
        <Button disabled={saving} onClick={close}>
          取消
        </Button>
        <Button type="submit" variant="primary" disabled={saving}>
          {saving ? '保存中…' : '保存'}
        </Button>
      </div>
    </>
  );
}

/** 新增配音时的服务卡片选择器，编辑已有配置时只读展示所属驱动。 */
export function SpeechDriverPicker({
  editing,
  driver,
  supportsSystemSay,
  saving,
  onSelectDriver,
}: {
  editing: boolean;
  driver: SpeechDriverKind;
  supportsSystemSay: boolean;
  saving: boolean;
  onSelectDriver: (next: SpeechDriverKind) => void;
}) {
  if (editing) {
    return (
      <div className={f.editingDriverRow}>
        <span>语音服务</span>
        <Badge>{SPEECH_DRIVERS[driver].label}</Badge>
      </div>
    );
  }
  return (
    <section className={f.formGroup}>
      <h3>选择服务</h3>
      <div className={f.driverGrid} role="radiogroup" aria-label="语音服务">
        {RECOMMENDED_DRIVERS.map((id) => {
          const item = SPEECH_DRIVERS[id];
          const unavailable = id === 'system_say' && !supportsSystemSay;
          const tag = unavailable ? '仅 macOS 可用' : 'tag' in item ? item.tag : undefined;
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={driver === id}
              disabled={saving || unavailable}
              title={unavailable ? '系统免费朗读（macOS say）仅 macOS 可用' : undefined}
              className={f.driverTile}
              onClick={() => onSelectDriver(id)}
            >
              <strong>{item.label}</strong>
              {tag && <small>{tag}</small>}
            </button>
          );
        })}
      </div>
      <div className={f.devDriverRow}>
        <span>开发者接入</span>
        {DEVELOPER_DRIVERS.map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={driver === id}
            disabled={saving}
            className={f.chipBtn}
            onClick={() => onSelectDriver(id)}
          >
            {SPEECH_DRIVERS[id].label}
          </button>
        ))}
      </div>
    </section>
  );
}
