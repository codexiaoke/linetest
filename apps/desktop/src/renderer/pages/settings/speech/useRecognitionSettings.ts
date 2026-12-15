import { useState } from 'react';
import {
  DEFAULT_ASR_MCP_TOOL_NAME,
  type PluginStatusSummary,
  type SpeechRecognitionSummary,
  type SpeechRecognitionConfig,
  type SpeechRecognitionDriver,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import type { CloudSettings, LocalSettings } from './SpeechRecognitionFields';

type Offline = Extract<SpeechRecognitionConfig, { driver: 'local_model' }>;
type Cloud = Pick<PluginStatusSummary, 'hasSecret' | 'publicSettings'>;
export interface RecognitionProps {
  recognition: SpeechRecognitionSummary;
  cloud?: Cloud | undefined;
  send: Send;
  localModels: WorkbenchSnapshot['localModels'];
  builtinProviders?: WorkbenchSnapshot['builtinProviders'];
  preflightCompute?: WorkbenchSnapshot['preflight']['compute'];
}

// 新用户从素材入口直达离线库。只改变展示的面板，未保存时绝不更改识别方式。
function initialDriver(recognition: SpeechRecognitionSummary, cloud?: Cloud) {
  if (
    recognition.driver === 'openai_plugin' &&
    !recognition.configured &&
    !recognition.openaiPluginConfigured &&
    !cloud?.hasSecret &&
    !cloud?.publicSettings.baseUrl &&
    !cloud?.publicSettings.asrModel
  )
    return 'local_model';
  return recognition.driver;
}

function recognitionChanged(
  recognition: SpeechRecognitionSummary,
  config: SpeechRecognitionConfig,
  remote: CloudSettings,
  cloud?: Cloud,
) {
  if (config.driver !== recognition.driver) return true;
  if (config.driver === 'mcp')
    return (
      config.command !== recognition.command ||
      config.args !== recognition.args ||
      config.toolName !== recognition.toolName ||
      config.language !== recognition.language
    );
  if (config.driver === 'local_model')
    return config.modelId !== recognition.localModelId || config.language !== recognition.language;
  return (
    remote.baseUrl !== (cloud?.publicSettings.baseUrl ?? '') ||
    remote.asrModel !== (cloud?.publicSettings.asrModel ?? '') ||
    Boolean(remote.apiKey || remote.custom)
  );
}

function saveRequest(config: SpeechRecognitionConfig, cloud: CloudSettings) {
  const type = 'save_speech_recognition' as const;
  if (config.driver === 'openai_plugin') {
    const { apiKey, baseUrl, asrModel } = cloud;
    return { type, config, cloud: { apiKey, baseUrl, asrModel } };
  }
  if (config.driver === 'local_model') return { type, config };
  return {
    type,
    config: {
      ...config,
      command: config.command.trim(),
      toolName: config.toolName.trim() || DEFAULT_ASR_MCP_TOOL_NAME,
    },
  };
}

function recognitionDefaults({ recognition, localModels, cloud }: RecognitionProps) {
  const { command, args, toolName, language, localModelId } = recognition;
  const models = localModels.installed.filter((m) => m.capability === 'asr' && m.verified);
  const defaults: Offline = {
    driver: 'local_model',
    modelId: localModelId || models[0]?.id || '',
    language,
  };
  const local: LocalSettings = { driver: 'mcp', command, args, toolName, language };
  const cloudFields = {
    baseUrl: cloud?.publicSettings.baseUrl ?? '',
    asrModel: cloud?.publicSettings.asrModel ?? '',
    apiKey: '',
  };
  return { models, defaults, local, cloudFields };
}

/** 各识别方式独立保留草稿，测试只针对已落盘配置，保存失败不丢输入。 */
export function useRecognitionSettings(props: RecognitionProps) {
  const { recognition, cloud, localModels, send } = props;
  const [selection, setSelection] = useState<SpeechRecognitionDriver>();
  const [mcpDraft, setMcp] = useState<LocalSettings>();
  const [offlineDraft, setOffline] = useState<Offline>();
  const [cloudDraft, setRemote] = useState<CloudSettings>();
  const [pending, setPending] = useState<'save' | 'test'>();
  const [saved, setSaved] = useState<'saved' | 'hadKey'>();
  const { testState } = recognition;
  const driver = selection ?? initialDriver(recognition, cloud);
  const { models, defaults, local, cloudFields } = recognitionDefaults(props);
  const offline = offlineDraft ?? defaults;
  const mcp = mcpDraft ?? local;
  const remote = cloudDraft ?? cloudFields;
  const config = driver === 'mcp' ? mcp : driver === 'local_model' ? offline : { driver };
  const dirty = recognitionChanged(recognition, config, remote, cloud);
  const testing = pending === 'test' || testState.status === 'testing';
  const disabled = Boolean(pending) || testing;
  const canUse = (id: string) => localModels.runtimeAvailable && models.some((m) => m.id === id);
  const blocked = disabled || (driver === 'local_model' && !canUse(offline.modelId));

  function reset() {
    setSelection(undefined);
    setMcp(undefined);
    setOffline(undefined);
    setRemote(undefined);
    setSaved(undefined);
  }

  async function save(next: SpeechRecognitionConfig = config) {
    if (disabled || (next.driver === 'local_model' && !canUse(next.modelId))) return;
    setPending('save');
    setSaved(undefined);
    try {
      if (!(await send(saveRequest(next, remote)))) return;
      reset();
      setSaved(next.driver === 'openai_plugin' && cloud?.hasSecret ? 'hadKey' : 'saved');
    } finally {
      setPending(undefined);
    }
  }

  async function test() {
    if (dirty || blocked) return;
    setSaved(undefined);
    setPending('test');
    try {
      await send({ type: 'test_speech_recognition' });
    } finally {
      setPending(undefined);
    }
  }
  return {
    driver,
    setSelection,
    models,
    offline,
    setOffline,
    mcp,
    setMcp,
    remote,
    setRemote,
    save,
    reset,
    disabled,
    dirty,
    setSaved,
    footer: {
      driver,
      dirty,
      saved,
      keyCleared: saved === 'hadKey' && !cloud?.hasSecret,
      testing,
      disabled: blocked,
      testState,
      onTest: test,
    },
  };
}
