import { Button, Disclosure, SegmentedControl } from '../../shared/ui';
import f from './SettingsForms.module.css';
import s from './SettingsPage.module.css';
import { CloudAsrPresetPicker } from './speech/CloudAsrPresetPicker';
import { LocalModelLibrarySection } from './speech/local-models/LocalModelLibrarySection';
import { LocalModelSelect } from './speech/LocalModelSelect';
import { LanguageSelect, LocalRecognitionFields } from './speech/SpeechRecognitionFields';
import {
  ASR_REFERENCE_REPO_URL,
  RecognitionFormFooter,
  RecognitionStatusBadge,
  VoiceCloudConsentCard,
} from './speech/SpeechRecognitionStatus';
import { useRecognitionSettings, type RecognitionProps } from './speech/useRecognitionSettings';

export { ASR_REFERENCE_REPO_URL };

const DRIVERS = [
  { value: 'local_model', label: '本地离线识别（推荐）' },
  { value: 'openai_plugin', label: '云端语音识别' },
] as const;

/** 常用入口优先展示离线模型和云端厂商，保留已选本地服务的启动参数与凭据遮罩。 */
export function SpeechRecognitionSettings(props: RecognitionProps) {
  const { recognition, send, cloud, preflightCompute, localModels, builtinProviders = [] } = props;
  const state = useRecognitionSettings(props);
  const { driver, disabled, offline, models, remote } = state;
  const mcp = driver === 'mcp';
  return (
    <div className={s.stack}>
      <p className={s.cardDesc}>把说话变成文字，用于字幕、口播精剪和对导演说话。</p>
      <section className={s.card}>
        <div className={s.cardHead}>
          <strong>识别方式</strong>
          <RecognitionStatusBadge
            dirty={state.dirty && (recognition.configured || !state.footer.disabled)}
            configured={recognition.configured}
          />
        </div>
        <form
          className={f.pluginForm}
          aria-label="语音识别配置表单"
          onSubmit={(event) => {
            event.preventDefault();
            return state.save();
          }}
          onChange={() => state.setSaved(undefined)}
        >
          <SegmentedControl
            label="语音识别方式"
            value={driver}
            options={DRIVERS}
            disabled={disabled}
            onChange={state.setSelection}
          />
          {driver === 'local_model' && (
            <>
              <LocalModelLibrarySection
                capability="asr"
                localModels={localModels}
                preflightCompute={preflightCompute}
                currentId={recognition.localModelId}
                disabled={disabled}
                onUse={(modelId) => state.save({ ...offline, modelId })}
                send={send}
              />
              <div className={f.fieldGrid}>
                <LocalModelSelect
                  capability="asr"
                  models={models}
                  value={offline.modelId}
                  disabled={disabled}
                  onChange={(modelId) => state.setOffline({ ...offline, modelId })}
                />
                <LanguageSelect
                  language={offline.language}
                  disabled={disabled}
                  onChange={(language) => state.setOffline({ ...offline, language })}
                />
              </div>
            </>
          )}
          {driver === 'openai_plugin' && (
            <CloudAsrPresetPicker
              value={remote}
              onChange={state.setRemote}
              disabled={disabled}
              hasSecret={Boolean(
                cloud?.hasSecret && (cloud.publicSettings.baseUrl ?? '') === remote.baseUrl,
              )}
              providers={builtinProviders}
              send={send}
              onReused={state.reset}
            />
          )}
          <Disclosure key={String(mcp)} title="高级 / 开发者本地 MCP 接入" defaultOpen={mcp}>
            <div className={f.inlineItems}>
              <Button
                variant="subtle"
                aria-pressed={mcp}
                disabled={disabled}
                onClick={() => state.setSelection('mcp')}
              >
                本地 MCP 服务（开发者）
              </Button>
              <Button
                disabled={disabled}
                onClick={() => send({ type: 'open_external_url', url: ASR_REFERENCE_REPO_URL })}
              >
                查看安装方法
              </Button>
            </div>
            {mcp && (
              <LocalRecognitionFields
                value={state.mcp}
                onChange={state.setMcp}
                hasSecret={recognition.hasSecret}
                disabled={disabled}
              />
            )}
          </Disclosure>
          <RecognitionFormFooter {...state.footer} />
        </form>
      </section>
      <VoiceCloudConsentCard voiceCloud={recognition.voiceCloud} send={send} />
    </div>
  );
}
