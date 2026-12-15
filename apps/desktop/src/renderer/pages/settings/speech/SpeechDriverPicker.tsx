import style from './local-models/LocalModelLibrary.module.css';
import type { SpeechDriverKind } from '@linetest/contracts';
import { Badge, Button, Disclosure } from '../../../shared/ui';
import f from '../SettingsForms.module.css';
import { DEVELOPER_DRIVERS, RECOMMENDED_DRIVERS, SPEECH_DRIVERS } from './speech-driver-catalog';

/** 配音配置表单底部的校验错误与保存/取消操作区。 */
export function SpeechProfileFormFooter({
  error,
  canSave,
  saving,
  close,
}: {
  error: string;
  canSave: boolean;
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
        <Button type="submit" variant="primary" disabled={saving || !canSave}>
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
  saving,
  onSelectDriver,
}: {
  editing: boolean;
  driver: SpeechDriverKind;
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
          const tag = 'tag' in item ? item.tag : undefined;
          return (
            <Button
              key={id}
              type="button"
              role="radio"
              aria-checked={driver === id}
              disabled={saving}
              className={f.driverTile + ' ' + style.tile}
              onClick={() => onSelectDriver(id)}
            >
              <strong>{item.label}</strong>
              {tag && <small>{tag}</small>}
            </Button>
          );
        })}
      </div>
      <Disclosure title="高级 / 开发者接口" defaultOpen={DEVELOPER_DRIVERS.includes(driver)}>
        <div className={f.devDriverRow} role="radiogroup" aria-label="开发者接口">
          {DEVELOPER_DRIVERS.map((id) => (
            <Button
              key={id}
              type="button"
              role="radio"
              aria-checked={driver === id}
              disabled={saving}
              className={f.chipBtn}
              onClick={() => onSelectDriver(id)}
            >
              {SPEECH_DRIVERS[id].label}
            </Button>
          ))}
        </div>
      </Disclosure>
    </section>
  );
}
