import { useState, type FormEvent } from 'react';
import {
  CustomHttpResponseModeSchema,
  type SpeechDriverKind,
  type SpeechProfileSummary,
} from '@linetest/contracts';
import { userError, isMacPlatform, type Send } from '../../shared/model';
import {
  Badge,
  Button,
  Dialog,
  Disclosure,
  FieldLabel,
  SegmentedControl,
  Select,
  Slider,
  Switch,
  TextArea,
  TextField,
} from '../../shared/ui';
import {
  DEVELOPER_DRIVERS,
  RECOMMENDED_DRIVERS,
  RESPONSE_MODES,
  SPEECH_DRIVERS,
  fieldLabel,
  fieldPlaceholder,
  isSecretField,
  miniMaxSite,
  optionalProfileFields,
  primaryProfileFields,
  readSpeechProfile,
  type SpeechProfileField,
} from './speech-profile-fields';
import s from './SettingsPage.module.css';
import f from './SettingsForms.module.css';

const SAVED_SECRET = '已保存，留空沿用';

/** 编辑器只从公开摘要回填，凭据仅随本次提交发送；新建时支持卡片选服务与音色快捷点选。 */
export function SpeechProfileForm({
  profile,
  initialDriver,
  send,
  close,
}: {
  profile?: SpeechProfileSummary | undefined;
  initialDriver?: SpeechDriverKind | undefined;
  send: Send;
  close: () => void;
}) {
  const supportsSystemSay = isMacPlatform();
  const fallbackDriver: SpeechDriverKind = supportsSystemSay ? 'system_say' : 'doubao_tts';
  const defaultDriver =
    profile?.driver ??
    (initialDriver && (supportsSystemSay || initialDriver !== 'system_say')
      ? initialDriver
      : fallbackDriver);
  const defaultMeta = SPEECH_DRIVERS[defaultDriver];
  const [driver, setDriver] = useState<SpeechDriverKind>(defaultDriver);
  const [name, setName] = useState(profile?.name ?? defaultMeta.defaultName);
  const [nameTouched, setNameTouched] = useState(Boolean(profile));
  const [voice, setVoice] = useState(
    profile?.voice ?? ('defaultVoice' in defaultMeta ? defaultMeta.defaultVoice : ''),
  );
  const [speed, setSpeed] = useState(profile?.speed ?? 1);
  const [enabled, setEnabled] = useState(profile?.enabled ?? true);
  const [responseMode, setResponseMode] = useState(profile?.responseMode ?? 'binary_wav');
  // 填写代理地址时保留原选择，清空地址后恢复。
  const [site, setSite] = useState(miniMaxSite(profile));
  const [customAddress, setCustomAddress] = useState(Boolean(profile?.baseUrl?.trim()));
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
    const nextMeta = SPEECH_DRIVERS[next];
    if (!nameTouched) setName(nextMeta.defaultName);
    setVoice('defaultVoice' in nextMeta && nextMeta.defaultVoice ? nextMeta.defaultVoice : '');
    setError('');
  }

  function renderField(field: SpeechProfileField) {
    const secret = isSecretField(field);
    return (
      <FieldLabel key={field}>
        {fieldLabel(field)}
        <TextField
          name={field}
          onChange={
            driver === 'minimax_tts' && field === 'baseUrl'
              ? (event) => setCustomAddress(Boolean(event.target.value.trim()))
              : undefined
          }
          type={secret ? 'password' : 'text'}
          autoComplete={secret ? 'new-password' : undefined}
          defaultValue={secret ? undefined : profile?.[field]}
          placeholder={secret && profile?.hasSecret ? SAVED_SECRET : fieldPlaceholder(field)}
          inputMode={field === 'sampleRate' ? 'numeric' : undefined}
          disabled={saving}
        />
      </FieldLabel>
    );
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const form = event.currentTarget;
    setError('');
    let request;
    try {
      const formData = new FormData(form);
      if (driver === 'minimax_tts') formData.set('site', site);
      if (driver !== 'mcp_speech') formData.set('speed', String(speed));
      request = readSpeechProfile(formData, driver, responseMode, enabled, profile);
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
          {!profile ? (
            <section className={f.formGroup}>
              <h3>选择服务</h3>
              <div className={f.driverGrid} role="radiogroup" aria-label="语音服务">
                {RECOMMENDED_DRIVERS.map((id) => {
                  const item = SPEECH_DRIVERS[id];
                  const active = driver === id;
                  const unavailable = id === 'system_say' && !supportsSystemSay;
                  return (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      disabled={saving || unavailable}
                      title={unavailable ? '系统免费朗读（macOS say）仅 macOS 可用' : undefined}
                      className={f.driverTile}
                      onClick={() => chooseDriver(id)}
                    >
                      <strong>{item.label}</strong>
                      {unavailable ? (
                        <small>仅 macOS 可用</small>
                      ) : (
                        'tag' in item && item.tag && <small>{item.tag}</small>
                      )}
                    </button>
                  );
                })}
              </div>
              <div className={f.devDriverRow}>
                <span>开发者接入</span>
                {DEVELOPER_DRIVERS.map((id) => {
                  const item = SPEECH_DRIVERS[id];
                  const active = driver === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      disabled={saving}
                      className={f.chipBtn}
                      onClick={() => chooseDriver(id)}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </section>
          ) : (
            <div className={f.editingDriverRow}>
              <span>语音服务</span>
              <Badge>{meta.label}</Badge>
            </div>
          )}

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

              {driver === 'custom_http' && (
                <div className={f.selectField}>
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

              {driver === 'minimax_tts' && (
                <div className={f.selectField}>
                  <span>服务站点</span>
                  {customAddress ? (
                    <span>自定义地址</span>
                  ) : (
                    <SegmentedControl
                      label="服务站点"
                      value={site}
                      onChange={setSite}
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
              )}
              {primaryFields.map((field) => renderField(field))}
            </div>

            {voicePresets && voicePresets.length > 0 && (
              <div className={f.presetRow} role="group" aria-label="推荐音色">
                <span>推荐音色</span>
                {voicePresets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={f.chipBtn}
                    aria-pressed={voice === preset.id}
                    disabled={saving}
                    onClick={() => setVoice(preset.id)}
                  >
                    {preset.label}
                  </button>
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
                  onChange={setSpeed}
                />
              </div>
            )}

            {driver === 'mcp_speech' && (
              <>
                <p className={s.cardDesc}>
                  语速由本地 MCP 服务决定。{profile?.configured ? '留空项将沿用已保存参数。' : ''}
                </p>
                <div className={f.fieldGrid}>
                  <FieldLabel>
                    启动命令
                    <TextField
                      name="mcpCommand"
                      placeholder={profile?.configured ? SAVED_SECRET : '/path/to/venv/bin/python'}
                      disabled={saving}
                    />
                  </FieldLabel>
                  <FieldLabel>
                    脚本与参数
                    <TextField
                      name="mcpArgs"
                      placeholder={
                        profile?.configured ? SAVED_SECRET : '/path/to/tts_mcp_server.py'
                      }
                      autoComplete="off"
                      spellCheck={false}
                      disabled={saving}
                    />
                  </FieldLabel>
                  <FieldLabel>
                    工具名
                    <TextField
                      name="mcpToolName"
                      placeholder={profile?.configured ? SAVED_SECRET : 'generate_voiceover'}
                      disabled={saving}
                    />
                  </FieldLabel>
                </div>
              </>
            )}

            {driver === 'custom_http' && (
              <div className={f.fieldGrid}>
                <FieldLabel>
                  请求头（每行「名称: 值」或 JSON）
                  <TextArea
                    name="headers"
                    rows={3}
                    placeholder={
                      profile ? '留空值可删除该请求头' : 'Authorization: Bearer your-key'
                    }
                    autoComplete="off"
                    spellCheck={false}
                    disabled={saving}
                  />
                </FieldLabel>
                <FieldLabel>
                  {'请求体模板（可用 {{text}} {{voice}} {{speed}}）'}
                  <TextArea
                    name="bodyTemplate"
                    rows={3}
                    placeholder='{"text": "{{text}}", "voice": "{{voice}}"}'
                    disabled={saving}
                  />
                </FieldLabel>
              </div>
            )}

            {(optionalFields.length > 0 || driver === 'mcp_speech') && (
              <div className={f.optionalDisclosure}>
                <Disclosure title="更多参数（可选）">
                  <div className={`${f.fieldGrid} ${f.optionalGrid}`}>
                    {optionalFields.map((field) => renderField(field))}
                    {driver === 'mcp_speech' && (
                      <>
                        <FieldLabel>
                          音频处理
                          <TextField
                            name="mcpProcessing"
                            placeholder={profile?.configured ? SAVED_SECRET : 'clarity'}
                            disabled={saving}
                          />
                        </FieldLabel>
                        <FieldLabel>
                          随机种子（可选）
                          <TextField
                            name="mcpSeed"
                            inputMode="numeric"
                            placeholder={profile?.configured ? SAVED_SECRET : '留空随机'}
                            disabled={saving}
                          />
                        </FieldLabel>
                      </>
                    )}
                  </div>
                </Disclosure>
              </div>
            )}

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
      </form>
    </Dialog>
  );
}
