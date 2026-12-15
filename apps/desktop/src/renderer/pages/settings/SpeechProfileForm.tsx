import { useState, type FormEvent } from 'react';
import type { SpeechDriverKind, SpeechProfileSummary } from '@linetest/contracts';
import { isMacPlatform, userError, type Send } from '../../shared/model';
import { Dialog, FieldLabel, Switch, TextField } from '../../shared/ui';
import f from './SettingsForms.module.css';
import {
  SPEECH_DRIVERS,
  miniMaxSite,
  optionalProfileFields,
  primaryProfileFields,
  readSpeechProfile,
} from './speech-profile-fields';
import { DriverAdvancedBody } from './speech/SpeechDriverAdvancedFields';
import { SpeechDriverPicker, SpeechProfileFormFooter } from './speech/SpeechDriverPicker';
import {
  DriverPrimaryExtras,
  SpeechProfileTextField,
  VoiceAndSpeedControls,
} from './speech/SpeechDriverSpecificFields';

interface SpeechProfileFormProps {
  profile?: SpeechProfileSummary | undefined;
  initialDriver?: SpeechDriverKind | undefined;
  send: Send;
  close: () => void;
}

function resolveInitialDriver(
  profile: SpeechProfileSummary | undefined,
  initialDriver: SpeechDriverKind | undefined,
  supportsSystemSay: boolean,
): SpeechDriverKind {
  if (profile) return profile.driver;
  if (initialDriver && (supportsSystemSay || initialDriver !== 'system_say')) return initialDriver;
  return supportsSystemSay ? 'system_say' : 'doubao_tts';
}

function defaultVoiceFor(driver: SpeechDriverKind): string {
  const meta = SPEECH_DRIVERS[driver];
  return 'defaultVoice' in meta && meta.defaultVoice ? meta.defaultVoice : '';
}

function buildSaveRequest({
  form,
  driver,
  responseMode,
  enabled,
  site,
  speed,
  profile,
}: {
  form: HTMLFormElement;
  driver: SpeechDriverKind;
  responseMode: NonNullable<SpeechProfileSummary['responseMode']>;
  enabled: boolean;
  site: 'cn' | 'global';
  speed: number;
  profile: SpeechProfileSummary | undefined;
}) {
  const formData = new FormData(form);
  if (driver === 'minimax_tts') formData.set('site', site);
  if (driver !== 'mcp_speech') formData.set('speed', String(speed));
  return readSpeechProfile({
    form: formData,
    driver,
    responseMode,
    enabled,
    previous: profile,
  });
}

function initialFormDefaults(
  profile: SpeechProfileSummary | undefined,
  initialDriver: SpeechDriverKind | undefined,
  supportsSystemSay: boolean,
) {
  const driver = resolveInitialDriver(profile, initialDriver, supportsSystemSay);
  return {
    driver,
    name: profile?.name ?? SPEECH_DRIVERS[driver].defaultName,
    voice: profile?.voice ?? defaultVoiceFor(driver),
    speed: profile?.speed ?? 1,
    enabled: profile?.enabled ?? true,
    responseMode: profile?.responseMode ?? ('binary_wav' as const),
    site: miniMaxSite(profile),
    customAddress: Boolean(profile?.baseUrl?.trim()),
  };
}

/** 编辑器只从公开摘要回填，凭据仅随本次提交发送；新建时支持卡片选服务与音色快捷点选。 */
export function SpeechProfileForm({ profile, initialDriver, send, close }: SpeechProfileFormProps) {
  const supportsSystemSay = isMacPlatform();
  const initial = initialFormDefaults(profile, initialDriver, supportsSystemSay);
  const [driver, setDriver] = useState<SpeechDriverKind>(initial.driver);
  const [name, setName] = useState(initial.name);
  const [nameTouched, setNameTouched] = useState(Boolean(profile));
  const [voice, setVoice] = useState(initial.voice);
  const [speed, setSpeed] = useState(initial.speed);
  const [enabled, setEnabled] = useState(initial.enabled);
  const [responseMode, setResponseMode] = useState(initial.responseMode);
  // 填写代理地址时保留原选择，清空地址后恢复。
  const [site, setSite] = useState(initial.site);
  const [customAddress, setCustomAddress] = useState(initial.customAddress);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const meta = SPEECH_DRIVERS[driver];
  const primaryFields = primaryProfileFields(driver, responseMode);
  const optionalFields = optionalProfileFields(driver);
  const voicePresets = 'voicePresets' in meta ? meta.voicePresets : undefined;

  function chooseDriver(next: SpeechDriverKind) {
    if (profile || next === driver) return;
    setDriver(next);
    setCustomAddress(false);
    if (!nameTouched) setName(SPEECH_DRIVERS[next].defaultName);
    setVoice(defaultVoiceFor(next));
    setError('');
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const form = event.currentTarget;
    setError('');
    let request;
    try {
      request = buildSaveRequest({ form, driver, responseMode, enabled, site, speed, profile });
    } catch (err) {
      setError(userError(err, '请检查配音设置。'));
      return;
    }
    setSaving(true);
    try {
      if (!(await send({ type: 'save_speech_profile', ...request }))) return;
      form.reset();
      close();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog size="wide" title={profile ? '编辑配音' : '添加配音'} close={() => !saving && close()}>
      <form className={f.speechForm} aria-label="配音配置表单" onSubmit={save}>
        <div className={f.formBody}>
          <SpeechDriverPicker
            editing={Boolean(profile)}
            driver={driver}
            supportsSystemSay={supportsSystemSay}
            saving={saving}
            onSelectDriver={chooseDriver}
          />
          <section key={driver} className={f.formGroup}>
            <div className={f.fieldGrid}>
              <FieldLabel>
                配置名称
                <TextField
                  name="name"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setNameTouched(true);
                  }}
                  maxLength={80}
                  required
                  disabled={saving}
                />
              </FieldLabel>
              <FieldLabel>
                音色
                <TextField
                  name="voice"
                  value={voice}
                  onChange={(e) => setVoice(e.target.value)}
                  placeholder={meta.voicePlaceholder}
                  disabled={saving}
                />
              </FieldLabel>
              <DriverPrimaryExtras
                driver={driver}
                responseMode={responseMode}
                site={site}
                customAddress={customAddress}
                saving={saving}
                onResponseModeChange={setResponseMode}
                onSiteChange={setSite}
              />
              {primaryFields.map((field) => (
                <SpeechProfileTextField
                  key={field}
                  field={field}
                  driver={driver}
                  profile={profile}
                  saving={saving}
                  onCustomAddressChange={setCustomAddress}
                />
              ))}
            </div>
            <VoiceAndSpeedControls
              driver={driver}
              voice={voice}
              voicePresets={voicePresets}
              speed={speed}
              saving={saving}
              onVoiceChange={setVoice}
              onSpeedChange={setSpeed}
            />
            <DriverAdvancedBody
              driver={driver}
              profile={profile}
              optionalFields={optionalFields}
              saving={saving}
              onCustomAddressChange={setCustomAddress}
            />
            {profile && (
              <div className={f.inlineItems}>
                <Switch
                  aria-label="启用配置"
                  checked={enabled}
                  onChange={setEnabled}
                  disabled={saving}
                />
                <span>启用此配音</span>
              </div>
            )}
          </section>
        </div>
        <SpeechProfileFormFooter error={error} saving={saving} close={close} />
      </form>
    </Dialog>
  );
}
