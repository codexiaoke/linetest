import { useState, type FormEvent } from 'react';
import {
  DEFAULT_ASR_MCP_TOOL_NAME,
  type PluginStatusSummary,
  type SpeechRecognitionDriver,
  type SpeechRecognitionSummary,
} from '@linetest/contracts';
import type { Send } from '../../shared/model';
import { Badge, Button, SegmentedControl } from '../../shared/ui';
import {
  CloudRecognitionFields,
  LocalRecognitionFields,
  type CloudSettings,
  type LocalSettings,
} from './SpeechRecognitionFields';
import s from './SettingsPage.module.css';
import f from './SettingsForms.module.css';

/** 本机服务独立发布，安装方法统一通过系统浏览器打开。 */
export const ASR_REFERENCE_REPO_URL = 'https://github.com/codexiaoke/linetest-asr-mcp';

const drivers = [
  { value: 'mcp', label: '本机识别（不上传）' },
  { value: 'openai_plugin', label: '云端识别' },
] as const;

interface SettingsProps {
  recognition: SpeechRecognitionSummary;
  cloud?: Pick<PluginStatusSummary, 'hasSecret' | 'publicSettings'> | undefined;
  send: Send;
}

/** 只暂存正在编辑的内容。保存成功后清除输入的密钥，按主进程回传的摘要提示是否要重填。 */
export function SpeechRecognitionSettings({ recognition, cloud, send }: SettingsProps) {
  const [selection, setSelection] = useState<SpeechRecognitionDriver>();
  const [localDraft, setLocalDraft] = useState<LocalSettings>();
  const [cloudDraft, setCloudDraft] = useState<CloudSettings>();
  const [pending, setPending] = useState<'save' | 'test'>();
  const [saved, setSaved] = useState<'saved' | 'hadKey'>();
  const driver = selection ?? recognition.driver;
  const { command, args, toolName, language, testState, voiceCloud } = recognition;
  const local = localDraft ?? { driver: 'mcp', command, args, toolName, language };
  const baseUrl = cloud?.publicSettings.baseUrl ?? '';
  const asrModel = cloud?.publicSettings.asrModel ?? '';
  const remote = cloudDraft ?? { baseUrl, asrModel, apiKey: '' };
  const dirty =
    driver !== recognition.driver ||
    (driver === 'mcp'
      ? local.command !== command ||
        local.args !== args ||
        local.toolName !== toolName ||
        local.language !== language
      : remote.baseUrl !== baseUrl || remote.asrModel !== asrModel || Boolean(remote.apiKey));
  const testing = pending === 'test' || testState.status === 'testing';
  const disabled = Boolean(pending) || testing;
  const keyCleared = saved === 'hadKey' && !cloud?.hasSecret;
  const install = (
    <Button
      variant="subtle"
      onClick={() => send({ type: 'open_external_url', url: ASR_REFERENCE_REPO_URL })}
    >
      查看安装方法
    </Button>
  );

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    setPending('save');
    setSaved(undefined);
    try {
      const ok = await send(
        driver === 'mcp'
          ? {
              type: 'save_speech_recognition',
              config: {
                ...local,
                command: local.command.trim(),
                toolName: local.toolName.trim() || DEFAULT_ASR_MCP_TOOL_NAME,
              },
            }
          : { type: 'save_speech_recognition', config: { driver }, cloud: remote },
      );
      if (!ok) return;
      setSelection(undefined);
      setLocalDraft(undefined);
      setCloudDraft(undefined);
      setSaved(driver === 'openai_plugin' && cloud?.hasSecret ? 'hadKey' : 'saved');
    } finally {
      setPending(undefined);
    }
  }

  async function test() {
    if (dirty || disabled) return;
    setSaved(undefined);
    setPending('test');
    try {
      await send({ type: 'test_speech_recognition' });
    } finally {
      setPending(undefined);
    }
  }

  return (
    <div className={s.stack}>
      <p className={s.cardDesc}>把说话变成文字，用于字幕、口播精剪和对导演说话。</p>
      <section className={s.card}>
        <div className={s.cardHead}>
          <strong>识别方式</strong>
          {dirty ? (
            <Badge>待保存</Badge>
          ) : (
            <Badge tone={recognition.configured ? 'success' : 'default'}>
              {recognition.configured ? '已配置' : '未配置'}
            </Badge>
          )}
        </div>
        <form
          className={f.pluginForm}
          aria-label="语音识别配置表单"
          onSubmit={save}
          onChange={() => setSaved(undefined)}
        >
          <SegmentedControl
            label="语音识别方式"
            value={driver}
            options={drivers}
            disabled={disabled}
            onChange={setSelection}
          />
          {driver === 'mcp' ? (
            <>
              <div className={f.inlineItems}>
                <p className={s.cardDesc}>
                  需要先在电脑上运行一个识别服务，装好后在这里填写启动方式。
                </p>
                {install}
              </div>
              <LocalRecognitionFields
                value={local}
                onChange={setLocalDraft}
                hasSecret={recognition.hasSecret}
                disabled={disabled}
              />
            </>
          ) : (
            <>
              <p className={s.cardDesc}>
                默认使用 OpenAI。用到识别时，声音会发到这个服务，画面不会上传。
              </p>
              <CloudRecognitionFields
                value={remote}
                onChange={setCloudDraft}
                hasSecret={Boolean(cloud?.hasSecret)}
                disabled={disabled}
              />
            </>
          )}
          <div className={f.formActions}>
            {dirty && <span className={s.cardDesc}>保存后可测试连接</span>}
            {!dirty && saved && (
              <span role="status" className={keyCleared ? f.recognitionError : f.savedHint}>
                {keyCleared ? '已保存。服务地址变了，请重新填写 Key' : '已保存'}
              </span>
            )}
            <Button variant="subtle" disabled={dirty || disabled} onClick={test}>
              {testing ? '测试中…' : '测试连接'}
            </Button>
            <Button type="submit" variant="primary" disabled={disabled}>
              保存
            </Button>
          </div>
          {!dirty && testing && driver === 'mcp' && (
            <p role="status" className={s.cardDesc}>
              首次启动可能需要加载模型，请稍候。
            </p>
          )}
          {!dirty && !testing && testState.status === 'error' && (
            <p role="alert" className={f.recognitionError}>
              {testState.message}
            </p>
          )}
          {!dirty && !testing && testState.status === 'ok' && (
            <p role="status" className={f.savedHint}>
              {testState.message}
            </p>
          )}
        </form>
      </section>
      <section className={s.card}>
        <strong>对导演说话</strong>
        <p className={s.cardDesc}>
          优先用本机识别。录音不会存进作品，识别完立即删除。只配了云端识别时，每次发送前会先问你。
        </p>
        {voiceCloud?.allowed && (
          <div className={f.inlineItems}>
            <p className={s.cardDesc}>
              已允许 {voiceCloud.origin} 识别语音指令。素材转写仍需逐个确认。
            </p>
            <Button variant="subtle" onClick={() => send({ type: 'revoke_voice_cloud_consent' })}>
              关闭长期授权
            </Button>
          </div>
        )}
      </section>
      {driver === 'openai_plugin' && (
        <aside className={s.card} aria-labelledby="asr-recommend-heading">
          <strong id="asr-recommend-heading">想完全不上传？</strong>
          <p className={s.cardDesc}>
            可以在自己电脑上运行免费的中文识别服务，按说明装好后选「本机识别」。
          </p>
          <div className={f.inlineItems}>{install}</div>
        </aside>
      )}
    </div>
  );
}
