import { useState, type FormEvent } from 'react';
import {
  DEFAULT_ASR_MCP_TOOL_NAME,
  SpeechRecognitionLanguageSchema,
  type SpeechRecognitionConfig,
  type SpeechRecognitionDriver,
  type SpeechRecognitionSummary,
} from '@linetest/contracts';
import type { Send } from '../../shared/model';
import { Badge, Button, FieldLabel, SegmentedControl, Select, TextField } from '../../shared/ui';
import s from './SettingsPage.module.css';
import f from './SettingsForms.module.css';

/** 参考实现独立发布，未指定仓库地址时保留部署说明。 */
export const ASR_REFERENCE_REPO_URL = 'https://github.com/codexiaoke/linetest-asr-mcp';

const drivers = [
  { value: 'mcp', label: '本地 MCP 服务' },
  { value: 'openai_plugin', label: '沿用插件页的云端识别' },
] as const;
const languages = [
  { value: 'auto', label: '自动检测' },
  { value: 'zh', label: '中文' },
  { value: 'en', label: '英文' },
] as const;

interface SettingsProps {
  recognition: SpeechRecognitionSummary;
  onOpenPluginSettings?: () => void;
  send: Send;
}

/** 推荐卡仅经工作台的外链请求在系统浏览器中打开参考实现。 */
export function AsrReferenceCard({
  url = ASR_REFERENCE_REPO_URL,
  send,
}: {
  url?: string;
  send: Send;
}) {
  return (
    <aside className={s.card} aria-labelledby="asr-recommend-heading">
      <strong id="asr-recommend-heading">推荐方案</strong>
      <p className={s.cardDesc}>
        Linetest 不内置识别模型。官方参考实现 <code>linetest-asr-mcp</code> 使用 sherpa-onnx 和
        Paraformer 中文模型，在本机运行，素材不出机器。
      </p>
      <p className={s.cardDesc}>请自行运行参考实现提供的下载命令获取模型，并确认模型许可证。</p>
      {url.trim() && (
        <div className={f.inlineItems}>
          <Button
            variant="subtle"
            onClick={() => send({ type: 'open_external_url', url: url.trim() })}
          >
            查看参考实现
          </Button>
        </div>
      )}
    </aside>
  );
}

function RecognitionForm({
  recognition,
  onOpenPluginSettings,
  send,
  onSaved,
}: SettingsProps & { onSaved: () => void }) {
  const [driver, setDriver] = useState<SpeechRecognitionDriver>(recognition.driver);
  const [mcp, setMcp] = useState({
    command: recognition.command,
    args: recognition.args,
    toolName: recognition.toolName,
    language: recognition.language,
  });
  const [pending, setPending] = useState<'save' | 'test'>();
  const config: SpeechRecognitionConfig =
    driver === 'mcp'
      ? {
          driver,
          ...mcp,
          command: mcp.command.trim(),
          toolName: mcp.toolName.trim() || DEFAULT_ASR_MCP_TOOL_NAME,
        }
      : { driver };
  const dirty =
    driver !== recognition.driver ||
    (config.driver === 'mcp' &&
      (config.command !== recognition.command ||
        config.args !== recognition.args ||
        config.toolName !== recognition.toolName ||
        config.language !== recognition.language));
  const cloudDisabled =
    recognition.driver === 'openai_plugin' &&
    recognition.openaiPluginConfigured &&
    !recognition.configured;
  const testing = pending === 'test' || recognition.testState.status === 'testing';
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending('save');
    try {
      if (await send({ type: 'save_speech_recognition', config })) onSaved();
    } finally {
      setPending(undefined);
    }
  }
  async function test() {
    if (dirty || pending || testing) return;
    setPending('test');
    try {
      await send({ type: 'test_speech_recognition' });
    } finally {
      setPending(undefined);
    }
  }

  return (
    <section className={s.card}>
      <div className={s.cardHead}>
        <strong>识别服务</strong>
        {dirty ? (
          <Badge>待保存</Badge>
        ) : (
          <Badge tone={recognition.configured ? 'success' : 'default'}>
            {recognition.configured ? '已配置' : cloudDisabled ? '插件未启用' : '未配置'}
          </Badge>
        )}
      </div>
      <form className={f.pluginForm} aria-label="语音识别配置表单" onSubmit={save}>
        <SegmentedControl
          label="语音识别驱动"
          value={driver}
          options={drivers}
          disabled={Boolean(pending)}
          onChange={setDriver}
        />
        {driver === 'mcp' ? (
          <>
            <div className={f.fieldGrid}>
              <FieldLabel>
                启动命令
                <TextField
                  name="command"
                  value={mcp.command}
                  onChange={(e) => setMcp({ ...mcp, command: e.target.value })}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={Boolean(pending)}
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
                  disabled={Boolean(pending)}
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
                  disabled={Boolean(pending)}
                  placeholder={DEFAULT_ASR_MCP_TOOL_NAME}
                />
              </FieldLabel>
              <div className={f.selectField}>
                <span>识别语言</span>
                <Select
                  aria-label="识别语言"
                  value={mcp.language}
                  options={languages}
                  disabled={Boolean(pending)}
                  onChange={(value) =>
                    setMcp({ ...mcp, language: SpeechRecognitionLanguageSchema.parse(value) })
                  }
                />
              </div>
            </div>
            {recognition.hasSecret && (
              <p className={s.cardDesc}>
                启动参数中的凭据已隐藏。修改命令或参数时，请重新填写凭据。
              </p>
            )}
          </>
        ) : (
          <div className={f.inlineItems}>
            <span className={s.cardDesc}>
              {recognition.openaiPluginConfigured
                ? '启用云端插件后，待识别的口播音频会发送至该服务。'
                : '请在「扩展能力」中启用并配置 OpenAI 兼容语音对齐插件。'}
            </span>
            {onOpenPluginSettings && (
              <Button variant="subtle" onClick={onOpenPluginSettings}>
                前往扩展能力
              </Button>
            )}
          </div>
        )}
        <div className={f.formActions}>
          {dirty && <span className={s.cardDesc}>保存后可测试连接</span>}
          <Button variant="subtle" disabled={dirty || Boolean(pending) || testing} onClick={test}>
            {testing ? '测试中…' : '连接测试'}
          </Button>
          <Button type="submit" variant="primary" disabled={Boolean(pending)}>
            保存
          </Button>
        </div>
        {!dirty && testing && driver === 'mcp' && (
          <p role="status" className={s.cardDesc}>
            首次启动可能需要加载模型，请稍候。
          </p>
        )}
        {!dirty && !testing && recognition.testState.status === 'error' && (
          <p role="alert" className={f.recognitionError}>
            {recognition.testState.message}
          </p>
        )}
        {!dirty && !testing && recognition.testState.status === 'ok' && (
          <p role="status" className={f.savedHint}>
            {recognition.testState.message}
          </p>
        )}
      </form>
    </section>
  );
}

/** 保存后重新从宿主公开摘要回填，轮换密钥后即使摘要相同也清除表单中的明文。 */
export function SpeechRecognitionSettings(props: SettingsProps) {
  const [revision, setRevision] = useState(0);
  const { driver, command, args, toolName, language } = props.recognition;
  return (
    <div className={s.stack}>
      <RecognitionForm
        key={JSON.stringify([revision, driver, command, args, toolName, language])}
        {...props}
        onSaved={() => setRevision((value) => value + 1)}
      />
      <section className={s.card}>
        <strong>对导演说话</strong>
        <p className={s.cardDesc}>
          优先使用本地识别。录音不会存入作品。本地识别时录音会短暂写入系统临时目录，识别完立即删除。
        </p>
        {props.recognition.voiceCloud && (
          <div className={f.inlineItems}>
            <p className={s.cardDesc}>
              {props.recognition.voiceCloud.allowed
                ? '已允许 ' + props.recognition.voiceCloud.origin + ' 识别语音指令。'
                : '使用 ' + props.recognition.voiceCloud.origin + ' 识别前会逐次询问。'}
              素材转写仍需逐个确认。
            </p>
            {props.recognition.voiceCloud.allowed && (
              <Button
                variant="subtle"
                onClick={() => props.send({ type: 'revoke_voice_cloud_consent' })}
              >
                关闭长期授权
              </Button>
            )}
          </div>
        )}
      </section>
      <AsrReferenceCard send={props.send} />
    </div>
  );
}
