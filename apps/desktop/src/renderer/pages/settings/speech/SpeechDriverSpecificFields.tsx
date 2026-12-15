import {
  CustomHttpResponseModeSchema,
  type CustomHttpResponseMode,
  type SpeechDriverKind,
  type SpeechProfileSummary,
} from '@linetest/contracts';
import {
  Button,
  FieldLabel,
  SegmentedControl,
  Select,
  Slider,
  TextField,
} from '../../../shared/ui';
import f from '../SettingsForms.module.css';
import {
  FIELD_LABELS,
  FIELD_PLACEHOLDERS,
  RESPONSE_MODES,
  type SpeechProfileField,
  type VoicePreset,
} from './speech-driver-catalog';

export const SAVED_SECRET_PLACEHOLDER = '已保存，留空沿用';

/** 单个配音字段输入项：密钥类保持空白占位，MiniMax 自定义地址联动站点显隐。 */
export function SpeechProfileTextField({
  field,
  driver,
  profile,
  saving,
  onCustomAddressChange,
}: {
  field: SpeechProfileField;
  driver: SpeechDriverKind;
  profile: SpeechProfileSummary | undefined;
  saving: boolean;
  onCustomAddressChange: (hasAddress: boolean) => void;
}) {
  const secret = field === 'apiKey' || field === 'accessToken';
  return (
    <FieldLabel>
      {FIELD_LABELS[field]}
      <TextField
        name={field}
        onChange={
          driver === 'minimax_tts' && field === 'baseUrl'
            ? (event) => onCustomAddressChange(Boolean(event.target.value.trim()))
            : undefined
        }
        type={secret ? 'password' : 'text'}
        autoComplete={secret ? 'new-password' : undefined}
        defaultValue={secret ? undefined : profile?.[field]}
        placeholder={
          secret && profile?.hasSecret ? SAVED_SECRET_PLACEHOLDER : FIELD_PLACEHOLDERS[field]
        }
        inputMode={field === 'sampleRate' ? 'numeric' : undefined}
        disabled={saving}
      />
    </FieldLabel>
  );
}

/** 自定义 HTTP 响应格式与 MiniMax 站点选择控件。 */
export function DriverPrimaryExtras({
  driver,
  responseMode,
  site,
  customAddress,
  saving,
  onResponseModeChange,
  onSiteChange,
}: {
  driver: SpeechDriverKind;
  responseMode: CustomHttpResponseMode;
  site: 'cn' | 'global';
  customAddress: boolean;
  saving: boolean;
  onResponseModeChange: (next: CustomHttpResponseMode) => void;
  onSiteChange: (next: 'cn' | 'global') => void;
}) {
  if (driver === 'custom_http') {
    return (
      <div className={f.selectField}>
        <span>响应格式</span>
        <Select
          aria-label="响应格式"
          options={RESPONSE_MODES}
          value={responseMode}
          disabled={saving}
          onChange={(value) => {
            const parsed = CustomHttpResponseModeSchema.safeParse(value);
            if (parsed.success) onResponseModeChange(parsed.data);
          }}
        />
      </div>
    );
  }
  if (driver === 'minimax_tts') {
    return (
      <div className={f.selectField}>
        <span>服务站点</span>
        {customAddress ? (
          <span>自定义地址</span>
        ) : (
          <SegmentedControl
            label="服务站点"
            value={site}
            onChange={onSiteChange}
            disabled={saving}
            options={[
              { value: 'cn', label: '国内（minimaxi.com）' },
              { value: 'global', label: '海外（minimax.io）' },
            ]}
          />
        )}
        <small>
          {customAddress
            ? '清空更多参数中的接口地址，即可选择站点。'
            : '密钥在哪个站申请的，就选哪个。'}
        </small>
      </div>
    );
  }
  return null;
}

/** 推荐音色快捷点选与语速滑块。 */
export function VoiceAndSpeedControls({
  driver,
  voice,
  voicePresets,
  speed,
  saving,
  onVoiceChange,
  onSpeedChange,
}: {
  driver: SpeechDriverKind;
  voice: string;
  voicePresets: readonly VoicePreset[] | undefined;
  speed: number;
  saving: boolean;
  onVoiceChange: (next: string) => void;
  onSpeedChange: (next: number) => void;
}) {
  return (
    <>
      {voicePresets && voicePresets.length > 0 && (
        <div className={f.presetRow} role="group" aria-label="推荐音色">
          <span>推荐音色</span>
          {voicePresets.map((preset) => (
            <Button
              key={preset.id}
              type="button"
              className={f.chipBtn}
              aria-pressed={voice === preset.id}
              disabled={saving}
              onClick={() => onVoiceChange(preset.id)}
            >
              {preset.label}
            </Button>
          ))}
        </div>
      )}
      {driver !== 'mcp_speech' && (
        <div className={f.speedRow}>
          <div className={f.speedHead}>
            <span>默认语速</span>
            <strong>{speed.toFixed(1)}×</strong>
          </div>
          <Slider
            aria-label="默认语速"
            min={0.5}
            max={2}
            step={0.1}
            value={speed}
            disabled={saving}
            onChange={onSpeedChange}
          />
        </div>
      )}
    </>
  );
}
