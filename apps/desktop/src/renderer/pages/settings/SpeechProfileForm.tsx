import { useState, type FormEvent } from 'react';
import {
  CustomHttpResponseModeSchema,
  SpeechDriverKindSchema,
  type SpeechProfileSummary,
} from '@linetest/contracts';
import type { Send } from '../../shared/model';
import {
  Badge,
  Button,
  Dialog,
  FieldLabel,
  Select,
  Switch,
  TextArea,
  TextField,
} from '../../shared/ui';
import {
  fieldLabel,
  isSecretField,
  profileFields,
  readSpeechProfile,
  RESPONSE_MODES,
  SPEECH_DRIVERS,
  SPEECH_DRIVER_OPTIONS,
} from './speech-profile-fields';
import s from './SettingsPage.module.css';

const SAVED_SECRET = '已保存，留空沿用';

/** 编辑器只从公开摘要回填，待提交的凭据仅存在于本次表单。 */
export function SpeechProfileForm({
  profile,
  send,
  close,
}: {
  profile?: SpeechProfileSummary | undefined;
  send: Send;
  close: () => void;
}) {
  const [driver, setDriver] = useState(profile?.driver ?? 'system_say');
  const [enabled, setEnabled] = useState(profile?.enabled ?? true);
  const [responseMode, setResponseMode] = useState(profile?.responseMode ?? 'binary_wav');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const registration = SPEECH_DRIVERS[driver];

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const form = event.currentTarget;
    setError('');
    let request;
    try {
      request = readSpeechProfile(new FormData(form), driver, responseMode, enabled, profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : '请检查语音配置。');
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
    <Dialog title={profile ? '编辑语音配置' : '新建语音配置'} close={() => !saving && close()}>
      <form className={s.stack} aria-label="语音配置表单" onSubmit={save}>
        <div className={s.pluginFields}>
          <FieldLabel>
            配置名称
            <TextField
              name="name"
              defaultValue={profile?.name}
              maxLength={80}
              required
              disabled={saving}
            />
          </FieldLabel>
          <div className={s.speechDriver}>
            <span>语音服务</span>
            <Select
              aria-label="语音服务"
              options={SPEECH_DRIVER_OPTIONS}
              value={driver}
              disabled={saving || Boolean(profile)}
              onChange={(value) => {
                const parsed = SpeechDriverKindSchema.safeParse(value);
                if (parsed.success) setDriver(parsed.data);
              }}
            />
          </div>
          <FieldLabel>
            声线
            <TextField
              name="voice"
              defaultValue={profile?.voice}
              placeholder={driver === 'system_say' ? 'Tingting' : undefined}
              disabled={saving}
            />
          </FieldLabel>
          {driver !== 'mcp_speech' && (
            <FieldLabel>
              默认语速（0.5–2.0 倍）
              <TextField
                name="speed"
                inputMode="decimal"
                defaultValue={profile?.speed ?? 1}
                disabled={saving}
              />
            </FieldLabel>
          )}
        </div>
        <div className={s.speechActions}>
          <Switch aria-label="启用配置" checked={enabled} onChange={setEnabled} disabled={saving} />
          <span>启用配置</span>
          {driver === 'elevenlabs_tts' && <Badge tone="accent">支持词级时间戳</Badge>}
        </div>
        <p className={s.cardDesc}>{registration.description}</p>
        <div key={driver} className={s.stack}>
          {driver === 'custom_http' && (
            <div className={s.speechDriver}>
              <span>响应格式</span>
              <Select
                aria-label="响应格式"
                options={RESPONSE_MODES}
                value={responseMode}
                disabled={saving}
                onChange={(value) => {
                  const parsed = CustomHttpResponseModeSchema.safeParse(value);
                  if (parsed.success) setResponseMode(parsed.data);
                }}
              />
            </div>
          )}
          <div className={s.pluginFields}>
            {profileFields(driver, responseMode).map((field) => {
              const secret = isSecretField(field);
              return (
                <FieldLabel key={field}>
                  {fieldLabel(field)}
                  <TextField
                    name={field}
                    type={secret ? 'password' : 'text'}
                    autoComplete={secret ? 'new-password' : undefined}
                    defaultValue={secret ? undefined : profile?.[field]}
                    placeholder={secret && profile?.hasSecret ? SAVED_SECRET : undefined}
                    inputMode={field === 'sampleRate' ? 'numeric' : undefined}
                    disabled={saving}
                  />
                </FieldLabel>
              );
            })}
          </div>
          {driver === 'mcp_speech' && (
            <FieldLabel>
              高级 JSON 参数（command、args、toolName）
              <TextArea name="extra" rows={3} placeholder="填写新的 MCP 参数" disabled={saving} />
            </FieldLabel>
          )}
          {driver === 'custom_http' && (
            <>
              <FieldLabel>
                请求头（每行一组「名称: 值」，也可填写 JSON）
                <TextArea
                  name="headers"
                  rows={3}
                  placeholder={
                    profile ? '例如 Authorization:' : '例如 Content-Type: application/json'
                  }
                  autoComplete="off"
                  spellCheck={false}
                  disabled={saving}
                />
              </FieldLabel>
              <FieldLabel>
                {'请求体模板（支持 {{text}}、{{voice}}、{{speed}}、{{model}}）'}
                <TextArea
                  name="bodyTemplate"
                  rows={3}
                  placeholder="填写新的请求体模板"
                  disabled={saving}
                />
                {profile && <small>留空值可删除该请求头，其余已保存的请求头会保留。</small>}
              </FieldLabel>
            </>
          )}
        </div>
        {error && (
          <p role="alert" className={s.speechError}>
            {error}
          </p>
        )}
        <div className={s.pluginFormFoot}>
          <Button disabled={saving} onClick={close}>
            取消
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? '保存中…' : '保存配置'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
