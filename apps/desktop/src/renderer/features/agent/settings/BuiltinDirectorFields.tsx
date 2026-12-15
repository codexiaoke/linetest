import type { BuiltinProviderCatalog } from '@linetest/contracts';
import { Switch, TextField } from '../../../shared/ui';
import { BuiltinModelPicker, formatContextWindow } from './BuiltinModelPicker';
import { BuiltinProviderPicker } from './BuiltinProviderPicker';
import d from './AgentSettingsDetail.module.css';
import p from './BuiltinPicker.module.css';

type ProviderEntry = BuiltinProviderCatalog['providers'][number];
type ModelEntry = ProviderEntry['models'][number];

export interface BuiltinDirectorFieldsProps {
  readonly catalog: BuiltinProviderCatalog;
  readonly provider: string;
  readonly entry: ProviderEntry | undefined;
  readonly model: string;
  readonly address: string;
  readonly apiKey: string;
  readonly custom: boolean;
  readonly customImages: boolean;
  readonly configured: boolean;
  readonly pending: boolean;
  readonly activeModelEntry: ModelEntry | undefined;
  readonly onChangeProvider: (id: string) => void;
  readonly onChangeModel: (value: string) => void;
  readonly onChangeAddress: (value: string) => void;
  readonly onChangeCustomImages: (checked: boolean) => void;
  readonly onChangeApiKey: (value: string) => void;
}

function ModelCapabilitySummary({
  activeModelEntry,
  custom,
}: {
  activeModelEntry: ModelEntry | undefined;
  custom: boolean;
}) {
  if (!activeModelEntry) {
    return <small>{custom ? '填写上游接口返回的模型 ID' : '选择该厂商下的默认对话模型'}</small>;
  }
  return (
    <div className={p.capabilityRow}>
      {activeModelEntry.supportsImages && (
        <span className={p.capabilityChip} data-tone="accent">
          支持看图
        </span>
      )}
      {activeModelEntry.reasoning && <span className={p.capabilityChip}>推理</span>}
      <span className={p.capabilityChip}>
        上下文 {formatContextWindow(activeModelEntry.contextWindow)}
      </span>
    </div>
  );
}

/** 内置导演表单字段集：厂商、模型、自定义地址、识图开关与凭据密钥。 */
export function BuiltinDirectorFields(props: BuiltinDirectorFieldsProps) {
  const {
    catalog,
    provider,
    entry,
    model,
    address,
    apiKey,
    custom,
    customImages,
    configured,
    pending,
    activeModelEntry,
  } = props;

  return (
    <>
      <div className={d.detailRow}>
        <div className={d.rowLabel}>
          <strong>模型厂商</strong>
          <small>按国内、海外与自定义 OpenAI 兼容接口选择</small>
        </div>
        <div className={d.rowControl}>
          <BuiltinProviderPicker
            value={provider}
            providers={catalog.providers}
            disabled={pending}
            onChange={props.onChangeProvider}
          />
        </div>
      </div>

      <div className={d.detailRow}>
        <div className={d.rowLabel}>
          <strong>模型名称</strong>
          <ModelCapabilitySummary activeModelEntry={activeModelEntry} custom={custom} />
        </div>
        <div className={d.rowControl}>
          {custom ? (
            <TextField
              aria-label="模型名称"
              required
              value={model}
              disabled={pending}
              placeholder="例如 gpt-4.1 / deepseek-chat"
              onChange={(e) => props.onChangeModel(e.target.value)}
            />
          ) : (
            <BuiltinModelPicker
              models={entry?.models ?? []}
              value={model}
              disabled={pending}
              onChange={props.onChangeModel}
            />
          )}
        </div>
      </div>

      {custom && (
        <>
          <div className={d.detailRow}>
            <div className={d.rowLabel}>
              <strong>接口地址</strong>
              <small>兼容 OpenAI Chat Completions 的 Base URL</small>
            </div>
            <div className={d.rowControl}>
              <TextField
                aria-label="接口地址"
                required
                type="url"
                value={address}
                disabled={pending}
                placeholder="https://api.example.com/v1"
                onChange={(e) => props.onChangeAddress(e.target.value)}
              />
            </div>
          </div>

          <div className={d.detailRow}>
            <div className={d.rowLabel}>
              <strong>支持图片输入</strong>
              <small>开启后导演可查看画面抽帧进行视觉自检</small>
            </div>
            <div className={d.rowControl}>
              <Switch
                aria-label="支持图片输入"
                checked={customImages}
                disabled={pending}
                onChange={props.onChangeCustomImages}
              />
            </div>
          </div>
        </>
      )}

      <div className={d.detailRow}>
        <div className={d.rowLabel}>
          <strong>模型 Key</strong>
          <small>
            {configured ? '已安全保存，留空保存将保留原 Key' : '仅保存在本机，不会回显明文'}
          </small>
        </div>
        <div className={d.rowControl}>
          <TextField
            aria-label="模型 Key"
            autoComplete="new-password"
            type="password"
            value={apiKey}
            disabled={pending}
            placeholder={configured ? '已配置' : '未配置模型 Key'}
            onChange={(e) => props.onChangeApiKey(e.target.value)}
          />
        </div>
      </div>
    </>
  );
}

export function computeBuiltinDirectorState(input: {
  saved:
    | {
        readonly provider: string;
        readonly model: string;
        readonly baseUrl?: string | undefined;
        readonly supportsImages: boolean;
        readonly apiKeyConfigured: boolean;
      }
    | null
    | undefined;
  catalog: BuiltinProviderCatalog;
  provider: string;
  model: string;
  address: string;
  apiKey: string;
  customImages: boolean;
  pending: boolean;
}) {
  const { saved, catalog, provider, model, address, apiKey, customImages, pending } = input;
  const entry = catalog.providers.find((item) => item.id === provider);
  const custom = provider === 'openai_compatible';
  const activeModelEntry = custom ? undefined : entry?.models.find((m) => m.id === model);
  const supportsImages = custom ? customImages : activeModelEntry?.supportsImages;
  const configured = Boolean(
    saved?.apiKeyConfigured &&
    saved.provider === provider &&
    (!custom || saved.baseUrl === address.trim().replace(/\/+$/, '')),
  );
  const saveDisabled = pending || !model.trim() || (!configured && !apiKey);
  const testDisabled = saveDisabled || (custom && !address.trim());
  return {
    entry,
    custom,
    activeModelEntry,
    supportsImages,
    configured,
    saveDisabled,
    testDisabled,
  };
}
