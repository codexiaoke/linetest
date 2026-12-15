import type { LocalModelCapability, WorkbenchSnapshot } from '@linetest/contracts';
import { Select } from '../../../shared/ui';
import f from '../SettingsForms.module.css';
import s from '../SettingsPage.module.css';

/** 两个表单共用模型选择器。旧配置引用已移除模型时留空，避免静默改用别的声音。 */
export function LocalModelSelect({
  models,
  capability,
  value,
  onChange,
  disabled,
}: {
  models: WorkbenchSnapshot['localModels']['installed'];
  capability: LocalModelCapability;
  value: string;
  onChange: (id: string) => void;
  disabled: boolean;
}) {
  const tts = capability === 'tts';
  const label = tts ? '配音模型' : '识别模型';
  if (!models.length) return <p className={s.cardDesc}>请先在上方获取或导入本地{label}</p>;
  return (
    <div className={f.selectField}>
      <span>{label}</span>
      <Select
        aria-label={label}
        name={tts ? 'localModelId' : 'modelId'}
        required
        options={models.map(({ id, name }) => ({ value: id, label: name }))}
        value={value}
        disabled={disabled}
        onChange={onChange}
      />
    </div>
  );
}
