import type { SpeechDriverKind, SpeechProfileSummary } from '@linetest/contracts';
import { Disclosure, FieldLabel, TextArea, TextField } from '../../../shared/ui';
import f from '../SettingsForms.module.css';
import s from '../SettingsPage.module.css';
import type { SpeechProfileField } from './speech-driver-catalog';
import { SAVED_SECRET_PLACEHOLDER, SpeechProfileTextField } from './SpeechDriverSpecificFields';

function McpPrimaryFields({ configured, saving }: { configured: boolean; saving: boolean }) {
  return (
    <>
      <p className={s.cardDesc}>
        语速由本地 MCP 服务决定。{configured ? '留空项将沿用已保存参数。' : ''}
      </p>
      <div className={f.fieldGrid}>
        <FieldLabel>
          启动命令
          <TextField
            name="mcpCommand"
            placeholder={configured ? SAVED_SECRET_PLACEHOLDER : '/path/to/venv/bin/python'}
            disabled={saving}
          />
        </FieldLabel>
        <FieldLabel>
          脚本与参数
          <TextField
            name="mcpArgs"
            placeholder={configured ? SAVED_SECRET_PLACEHOLDER : '/path/to/tts_mcp_server.py'}
            autoComplete="off"
            spellCheck={false}
            disabled={saving}
          />
        </FieldLabel>
        <FieldLabel>
          工具名
          <TextField
            name="mcpToolName"
            placeholder={configured ? SAVED_SECRET_PLACEHOLDER : 'generate_voiceover'}
            disabled={saving}
          />
        </FieldLabel>
      </div>
    </>
  );
}

function CustomHttpBodyFields({ editing, saving }: { editing: boolean; saving: boolean }) {
  return (
    <div className={f.fieldGrid}>
      <FieldLabel>
        请求头（每行「名称: 值」或 JSON）
        <TextArea
          name="headers"
          rows={3}
          placeholder={editing ? '留空值可删除该请求头' : 'Authorization: Bearer your-key'}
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
  );
}

function McpOptionalFields({ configured, saving }: { configured: boolean; saving: boolean }) {
  return (
    <>
      <FieldLabel>
        音频处理
        <TextField
          name="mcpProcessing"
          placeholder={configured ? SAVED_SECRET_PLACEHOLDER : 'clarity'}
          disabled={saving}
        />
      </FieldLabel>
      <FieldLabel>
        随机种子（可选）
        <TextField
          name="mcpSeed"
          inputMode="numeric"
          placeholder={configured ? SAVED_SECRET_PLACEHOLDER : '留空随机'}
          disabled={saving}
        />
      </FieldLabel>
    </>
  );
}

/** 本地 MCP 启动参数、自定义 HTTP 请求体模板与折叠可选参数区。 */
export function DriverAdvancedBody({
  driver,
  profile,
  optionalFields,
  saving,
  onCustomAddressChange,
}: {
  driver: SpeechDriverKind;
  profile: SpeechProfileSummary | undefined;
  optionalFields: readonly SpeechProfileField[];
  saving: boolean;
  onCustomAddressChange: (hasAddress: boolean) => void;
}) {
  const configured = Boolean(profile?.configured);
  const hasOptional = optionalFields.length > 0 || driver === 'mcp_speech';

  return (
    <>
      {driver === 'mcp_speech' && <McpPrimaryFields configured={configured} saving={saving} />}
      {driver === 'custom_http' && (
        <CustomHttpBodyFields editing={Boolean(profile)} saving={saving} />
      )}
      {hasOptional && (
        <div className={f.optionalDisclosure}>
          <Disclosure title="更多参数（可选）">
            <div className={`${f.fieldGrid} ${f.optionalGrid}`}>
              {optionalFields.map((field) => (
                <SpeechProfileTextField
                  key={field}
                  field={field}
                  driver={driver}
                  profile={profile}
                  saving={saving}
                  onCustomAddressChange={onCustomAddressChange}
                />
              ))}
              {driver === 'mcp_speech' && (
                <McpOptionalFields configured={configured} saving={saving} />
              )}
            </div>
          </Disclosure>
        </div>
      )}
    </>
  );
}
