import {
  DEFAULT_ASR_MCP_TOOL_NAME,
  SpeechRecognitionLanguageSchema,
  type DesktopRequest,
  type SpeechRecognitionConfig,
} from '@linetest/contracts';
import { Disclosure, FieldLabel, Select, TextField } from '../../../shared/ui';
import s from '../SettingsPage.module.css';
import f from '../SettingsForms.module.css';

const languages = [
  { value: 'auto', label: '自动检测' },
  { value: 'zh', label: '中文' },
  { value: 'en', label: '英文' },
] as const;

/** 本机识别的高级选项，保留已隐藏的启动参数供主进程核对。 */
export type LocalSettings = Extract<SpeechRecognitionConfig, { driver: 'mcp' }>;
/** 只有本次填写的 Key 可以进入保存请求，已保存的 Key 不回填。 */
export type CloudSettings = NonNullable<
  Extract<DesktopRequest, { type: 'save_speech_recognition' }>['cloud']
>;

interface FieldProps<T> {
  value: T;
  onChange: (value: T) => void;
  hasSecret: boolean;
  disabled: boolean;
}

/** 高级设置折叠时保留所有字段，切换语言不改动启动参数。 */
export function LocalRecognitionFields({
  value: mcp,
  onChange: setMcp,
  hasSecret,
  disabled,
}: FieldProps<LocalSettings>) {
  return (
    <Disclosure title="高级设置">
      <div className={`${f.fieldGrid} ${f.optionalGrid}`}>
        <FieldLabel>
          启动命令
          <TextField
            name="command"
            value={mcp.command}
            onChange={(e) => setMcp({ ...mcp, command: e.target.value })}
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            placeholder="/path/to/venv/bin/python"
          />
        </FieldLabel>
        <FieldLabel>
          启动参数
          <TextField
            name="args"
            value={mcp.args}
            onChange={(e) => setMcp({ ...mcp, args: e.target.value })}
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            placeholder="服务脚本路径及参数"
          />
        </FieldLabel>
        <FieldLabel>
          工具名
          <TextField
            name="toolName"
            value={mcp.toolName}
            onChange={(e) => setMcp({ ...mcp, toolName: e.target.value })}
            spellCheck={false}
            disabled={disabled}
            placeholder={DEFAULT_ASR_MCP_TOOL_NAME}
          />
        </FieldLabel>
        <div className={f.selectField}>
          <span>识别语言</span>
          <Select
            aria-label="识别语言"
            value={mcp.language}
            options={languages}
            disabled={disabled}
            onChange={(value) =>
              setMcp({ ...mcp, language: SpeechRecognitionLanguageSchema.parse(value) })
            }
          />
        </div>
      </div>
      {hasSecret && (
        <p className={s.cardDesc}>启动参数中的凭据已隐藏。修改命令或参数时，请重新填写凭据。</p>
      )}
    </Disclosure>
  );
}

/** 服务地址和模型留空时使用宿主默认值。 */
export function CloudRecognitionFields({
  value,
  onChange,
  hasSecret,
  disabled,
}: FieldProps<CloudSettings>) {
  return (
    <>
      <FieldLabel>
        API Key
        <TextField
          type="password"
          name="apiKey"
          autoComplete="new-password"
          value={value.apiKey}
          disabled={disabled}
          onChange={(e) => onChange({ ...value, apiKey: e.target.value })}
          placeholder={hasSecret ? '已保存，留空继续使用' : '粘贴 API Key'}
        />
      </FieldLabel>
      <p className={s.cardDesc}>换了服务地址需要重新填写 Key。</p>
      <Disclosure title="高级设置">
        <div className={`${f.fieldGrid} ${f.optionalGrid}`}>
          <FieldLabel>
            服务地址
            <TextField
              name="baseUrl"
              type="url"
              autoComplete="off"
              spellCheck={false}
              value={value.baseUrl}
              disabled={disabled}
              onChange={(e) => onChange({ ...value, baseUrl: e.target.value })}
              placeholder="https://api.openai.com/v1"
            />
          </FieldLabel>
          <FieldLabel>
            识别模型
            <TextField
              name="asrModel"
              value={value.asrModel}
              disabled={disabled}
              spellCheck={false}
              onChange={(e) => onChange({ ...value, asrModel: e.target.value })}
              placeholder="whisper-1"
            />
          </FieldLabel>
        </div>
      </Disclosure>
    </>
  );
}
