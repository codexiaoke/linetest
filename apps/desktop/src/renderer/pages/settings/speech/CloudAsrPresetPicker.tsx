import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { Button } from '../../../shared/ui';
import f from '../SettingsForms.module.css';
import s from '../SettingsPage.module.css';
import { CloudRecognitionFields, type CloudSettings } from './SpeechRecognitionFields';
import { ProviderKeyReuseBar } from './ProviderKeyReuseBar';

const presets = [
  {
    name: '阿里百炼',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    asrModel: 'qwen3-asr-flash',
  },
  {
    name: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    asrModel: 'FunAudioLLM/SenseVoiceSmall',
  },
  { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', asrModel: 'whisper-large-v3-turbo' },
  { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', asrModel: 'whisper-1' },
];

/** 选择预设只改草稿，切换接收音轨的服务时绝不把上一个厂商的输入密钥带过去。 */
export function CloudAsrPresetPicker({
  value,
  onChange,
  hasSecret,
  disabled,
  providers,
  send,
  onReused,
}: {
  value: CloudSettings;
  onChange: (draft: CloudSettings) => void;
  hasSecret: boolean;
  disabled: boolean;
  providers: WorkbenchSnapshot['builtinProviders'];
  send: Send;
  onReused: () => void;
}) {
  const editingCustom = Boolean(value.custom);
  const address = value.baseUrl.replace(/\/+$/, '') || 'https://api.openai.com/v1';
  const selected = editingCustom ? undefined : presets.find((p) => p.baseUrl === address);
  return (
    <>
      <div className={f.inlineItems} role="group" aria-label="云端识别服务">
        {presets.map((p) => (
          <Button
            key={p.name}
            variant="subtle"
            size="md"
            disabled={disabled}
            aria-pressed={selected === p}
            onClick={() => {
              onChange({
                baseUrl: p.baseUrl,
                asrModel: p.asrModel,
                apiKey: selected === p ? value.apiKey : '',
              });
            }}
          >
            {p.name}
          </Button>
        ))}
        <Button
          variant="subtle"
          size="md"
          disabled={disabled}
          aria-pressed={!selected}
          onClick={() => {
            if (!selected) return;
            onChange({ baseUrl: '', asrModel: '', apiKey: '', custom: true });
          }}
        >
          自定义接口
        </Button>
      </div>
      <p className={s.cardDesc}>识别时只把声音发给所选服务，画面不会上传。</p>
      {selected?.name === '阿里百炼' && (
        <p className={f.migrationWarning}>
          百炼的识别接口与当前转写插件不同，需接入兼容转写的服务才能使用。
        </p>
      )}
      {selected?.name === '硅基流动' && (
        <p className={s.cardDesc}>逐句字幕需要服务返回逐词时间戳，只有文本时无法对齐。</p>
      )}
      <ProviderKeyReuseBar
        target="asr"
        providers={providers}
        send={send}
        disabled={disabled}
        onReused={onReused}
      />
      <CloudRecognitionFields
        key={String(editingCustom)}
        value={value}
        disabled={disabled}
        onChange={onChange}
        custom={!selected}
        hasSecret={hasSecret && !editingCustom}
      />
    </>
  );
}
