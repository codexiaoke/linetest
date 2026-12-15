import type { LocalModelCapability, WorkbenchSnapshot } from '@linetest/contracts';
import { Select, FieldLabel, TextField } from '../../../shared/ui';
import f from '../SettingsForms.module.css';
import s from '../SettingsPage.module.css';

/** 两个表单共用模型选择器。旧配置引用已移除模型时留空，避免静默改用别的声音。 */
export function LocalModelSelect({
  models,
  editingModelId,
  capability,
  value,
  onChange,
  disabled,
}: {
  models: WorkbenchSnapshot['localModels']['installed'];
  editingModelId?: string | undefined;
  capability: LocalModelCapability;
  value: string;
  onChange: (id: string) => void;
  disabled: boolean;
}) {
  const tts = capability === 'tts';
  const label = tts ? '配音模型' : '识别模型';
  if (!models.length) return <p className={s.cardDesc}>请先在上方获取或导入本地{label}</p>;
  const reference = tts && models.some((m) => m.id === value && m.architecture === 'zipvoice');
  const keep = editingModelId === value;
  return (
    <>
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
      {reference && (
        <>
          <FieldLabel>
            已授权的参考 WAV 路径
            <TextField
              name="refAudioPath"
              disabled={disabled}
              required={!keep}
              placeholder={keep ? '留空沿用原录音' : '输入完整文件路径'}
            />
          </FieldLabel>
          <FieldLabel>
            参考录音原文
            <TextField
              name="refText"
              disabled={disabled}
              required={!keep}
              placeholder={keep ? '留空沿用原文' : ''}
            />
          </FieldLabel>
        </>
      )}
    </>
  );
}
