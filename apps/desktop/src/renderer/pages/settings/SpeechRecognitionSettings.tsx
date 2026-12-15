import { useState, type FormEvent } from 'react';
import {
  DEFAULT_ASR_MCP_TOOL_NAME,
  type PluginStatusSummary,
  type SpeechRecognitionDriver,
  type SpeechRecognitionSummary,
} from '@linetest/contracts';
import type { Send } from '../../shared/model';
import { Button, SegmentedControl } from '../../shared/ui';
import f from './SettingsForms.module.css';
import s from './SettingsPage.module.css';
import {
  CloudRecognitionFields,
  LocalRecognitionFields,
  type CloudSettings,
  type LocalSettings,
} from './speech/SpeechRecognitionFields';
import {
  ASR_REFERENCE_REPO_URL,
  LocalAsrRecommendation,
  RecognitionFormFooter,
  RecognitionStatusBadge,
  VoiceCloudConsentCard,
} from './speech/SpeechRecognitionStatus';

export { ASR_REFERENCE_REPO_URL };

const DRIVERS = [
  { value: 'mcp', label: '本机识别（不上传）' },
  { value: 'openai_plugin', label: '云端识别' },
] as const;

interface SettingsProps {
  recognition: SpeechRecognitionSummary;
  cloud?: Pick<PluginStatusSummary, 'hasSecret' | 'publicSettings'> | undefined;
  send: Send;
}

function savedCloudSettings(cloud: SettingsProps['cloud']) {
  return {
    baseUrl: cloud?.publicSettings.baseUrl ?? '',
    asrModel: cloud?.publicSettings.asrModel ?? '',
  };
}

function isRecognitionDirty({
  driver,
  recognition,
  local,
  remote,
  savedCloud,
}: {
  driver: SpeechRecognitionDriver;
  recognition: SpeechRecognitionSummary;
  local: LocalSettings;
  remote: CloudSettings;
  savedCloud: { baseUrl: string; asrModel: string };
}): boolean {
  if (driver !== recognition.driver) return true;
  if (driver === 'mcp') {
    return (
      local.command !== recognition.command ||
      local.args !== recognition.args ||
      local.toolName !== recognition.toolName ||
      local.language !== recognition.language
    );
  }
  return (
    remote.baseUrl !== savedCloud.baseUrl ||
    remote.asrModel !== savedCloud.asrModel ||
    Boolean(remote.apiKey)
  );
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
  const savedCloud = savedCloudSettings(cloud);
  const remote = cloudDraft ?? { ...savedCloud, apiKey: '' };
  const dirty = isRecognitionDirty({ driver, recognition, local, remote, savedCloud });
  const testing = pending === 'test' || testState.status === 'testing';
  const disabled = Boolean(pending) || testing;
  const actionsDisabled = disabled || driver === 'local_model';
  const keyCleared = saved === 'hadKey' && !cloud?.hasSecret;
  const openInstallGuide = () => send({ type: 'open_external_url', url: ASR_REFERENCE_REPO_URL });

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (actionsDisabled) return;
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
    if (dirty || actionsDisabled) return;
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
          <RecognitionStatusBadge dirty={dirty} configured={recognition.configured} />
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
            options={DRIVERS}
            disabled={disabled}
            onChange={setSelection}
          />
          {driver === 'local_model' ? (
            <p className={s.cardDesc}>本地离线识别引擎尚未接入</p>
          ) : driver === 'mcp' ? (
            <>
              <div className={f.inlineItems}>
                <p className={s.cardDesc}>
                  需要先在电脑上运行一个识别服务，装好后在这里填写启动方式。
                </p>
                <Button variant="subtle" onClick={openInstallGuide}>
                  查看安装方法
                </Button>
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
          <RecognitionFormFooter
            dirty={dirty}
            saved={saved}
            keyCleared={keyCleared}
            testing={testing}
            disabled={actionsDisabled}
            driver={driver}
            testState={testState}
            onTest={() => void test()}
          />
        </form>
      </section>
      <VoiceCloudConsentCard voiceCloud={voiceCloud} send={send} />
      {driver === 'openai_plugin' && <LocalAsrRecommendation onOpenInstall={openInstallGuide} />}
    </div>
  );
}
