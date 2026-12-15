import { useState, type FormEvent } from 'react';
import type {
  WorkbenchSnapshot,
  SpeechDriverKind,
  SpeechProfileSummary,
} from '@linetest/contracts';
import { userError, type Send } from '../../shared/model';
import { Dialog, FieldLabel, Switch, TextField } from '../../shared/ui';
import f from './SettingsForms.module.css';
import {
  miniMaxSite,
  optionalProfileFields,
  primaryProfileFields,
  readSpeechProfile,
} from './speech-profile-fields';
import { useProfileVoice } from './speech/useProfileVoice';
import { LocalModelSelect } from './speech/LocalModelSelect';
import { DriverAdvancedBody } from './speech/SpeechDriverAdvancedFields';
import { SpeechDriverPicker, SpeechProfileFormFooter } from './speech/SpeechDriverPicker';
import {
  DriverPrimaryExtras,
  SpeechProfileTextField,
  VoiceAndSpeedControls,
} from './speech/SpeechDriverSpecificFields';

interface SpeechProfileFormProps {
  profile?: SpeechProfileSummary | undefined;
  initialModelId?: string | undefined;
  models?: WorkbenchSnapshot['localModels']['installed'];
  initialDriver?: SpeechDriverKind | undefined;
  send: Send;
  close: () => void;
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

function initialFormDefaults(profile: SpeechProfileSummary | undefined) {
  return {
    speed: profile?.speed ?? 1,
    enabled: profile?.enabled ?? true,
    responseMode: profile?.responseMode ?? ('binary_wav' as const),
    site: miniMaxSite(profile),
    customAddress: Boolean(profile?.baseUrl?.trim()),
  };
}

/** 编辑器只从公开摘要回填，凭据仅随本次提交发送；新建时支持卡片选服务与音色快捷点选。 */
export function SpeechProfileForm({
  profile,
  initialModelId,
  models = [],
  initialDriver = initialModelId ? 'local_model' : 'doubao_tts',
  send,
  close,
}: SpeechProfileFormProps) {
  const initial = initialFormDefaults(profile);
  const fields = useProfileVoice({ profile, initialModelId, models, initialDriver });
  const { driver, offline, model } = fields;
  const [speed, setSpeed] = useState(initial.speed);
  const [enabled, setEnabled] = useState(initial.enabled);
  const [responseMode, setResponseMode] = useState(initial.responseMode);
  // 填写代理地址时保留原选择，清空地址后恢复。
  const [site, setSite] = useState(initial.site);
  const [customAddress, setCustomAddress] = useState(initial.customAddress);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  function chooseDriver(next: SpeechDriverKind) {
    if (profile || next === driver) return;
    fields.changeDriver(next);
    setCustomAddress(false);
    setError('');
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || (offline && !model)) return;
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
      if (initialModelId && offline)
        await send({ type: 'set_active_speech_profile', profileId: request.profile.id });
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
            saving={saving}
            onSelectDriver={chooseDriver}
          />
          <section key={driver} className={f.formGroup}>
            <div className={f.fieldGrid}>
              <FieldLabel>
                配置名称
                <TextField
                  name="name"
                  value={fields.name}
                  onChange={(e) => fields.setName(e.target.value)}
                  maxLength={80}
                  required
                  disabled={saving}
                />
              </FieldLabel>
              {offline && (
                <LocalModelSelect
                  capability="tts"
                  editingModelId={profile?.localModelId}
                  models={models}
                  value={model?.id ?? ''}
                  onChange={fields.chooseModel}
                  disabled={saving}
                />
              )}
              <FieldLabel>
                音色
                <TextField
                  name="voice"
                  value={fields.voice}
                  onChange={(e) => fields.setVoice(e.target.value)}
                  placeholder={fields.placeholder}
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
              {primaryProfileFields(driver, responseMode).map((field) => (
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
              voice={fields.voice}
              voicePresets={fields.voicePresets}
              speed={speed}
              saving={saving}
              onVoiceChange={fields.setVoice}
              onSpeedChange={setSpeed}
            />
            <DriverAdvancedBody
              driver={driver}
              profile={profile}
              optionalFields={optionalProfileFields(driver)}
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
        <SpeechProfileFormFooter
          canSave={!offline || Boolean(model)}
          error={error}
          saving={saving}
          close={close}
        />
      </form>
    </Dialog>
  );
}
