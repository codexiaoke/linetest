import type { BuiltinProviderAccount, BuiltinProviderCatalog } from '@linetest/contracts';
import { BuiltinApiFormatSchema } from '@linetest/contracts';
import { FieldLabel, Select, Switch, TextField } from '../../../shared/ui';
import { BuiltinProviderPicker } from './BuiltinProviderPicker';
import { createAccount, customProvider, isCustom } from './builtin/accounts';
import s from './builtin/Providers.module.css';

/** 厂商和接口地址共同决定密钥发往何处，切换时丢弃明文，绝不跨地址复用。 */
export function BuiltinDirectorFields({
  draft,
  catalog,
  configured,
  pending,
  update,
}: {
  draft: BuiltinProviderAccount;
  catalog: BuiltinProviderCatalog;
  configured: boolean;
  pending: boolean;
  update: (patch: Partial<BuiltinProviderAccount>) => void;
}) {
  const custom = isCustom(draft.provider);
  const format = draft.apiFormat ?? 'openai-completions';
  return (
    <>
      <div className={s.pair}>
        <FieldLabel>
          账号名称
          <TextField
            aria-label="账号名称"
            required
            maxLength={80}
            value={draft.name}
            onChange={(e) => update({ name: e.target.value })}
          />
        </FieldLabel>
        <div className={s.field}>
          模型厂商
          <BuiltinProviderPicker
            providers={catalog.providers}
            value={custom ? customProvider : draft.provider}
            disabled={pending}
            onChange={(provider) => {
              if (draft.provider === provider) return;
              update({
                ...createAccount(catalog, provider, draft.id),
                enabled: draft.enabled,
                apiFormat: isCustom(provider) ? 'openai-completions' : undefined,
                apiKey: undefined,
                baseUrl: undefined,
                compat: undefined,
              });
            }}
          />
        </div>
      </div>
      {custom && (
        <div className={s.field}>
          接口协议
          <Select
            aria-label="接口协议"
            value={format}
            options={BuiltinApiFormatSchema.options.map((value) => ({ value, label: value }))}
            onChange={(value) =>
              update({ apiFormat: BuiltinApiFormatSchema.parse(value), compat: undefined })
            }
          />
        </div>
      )}
      <FieldLabel>
        接口地址{!custom && '（选填）'}
        <TextField
          type="url"
          aria-label="接口地址"
          required={custom}
          placeholder={custom ? 'https://api.example.com/v1' : '留空使用官方地址'}
          value={draft.baseUrl ?? ''}
          onChange={(e) => update({ baseUrl: e.target.value || undefined, apiKey: undefined })}
        />
      </FieldLabel>
      <FieldLabel>
        模型 Key
        <TextField
          type="password"
          autoComplete="new-password"
          aria-label="模型 Key"
          placeholder={configured ? '已配置，留空保留原 Key' : '未配置模型 Key'}
          required={!configured}
          value={draft.apiKey ?? ''}
          onChange={(e) => update({ apiKey: e.target.value || undefined })}
        />
      </FieldLabel>
      {custom && format === 'openai-completions' && (
        <div className={s.line}>
          透传 DeepSeek 推理思考字段 reasoning_content
          <Switch
            aria-label="透传推理思考字段 reasoning_content"
            checked={draft.compat?.reasoningContentField ?? false}
            onChange={(reasoningContentField) => update({ compat: { reasoningContentField } })}
          />
        </div>
      )}
    </>
  );
}
