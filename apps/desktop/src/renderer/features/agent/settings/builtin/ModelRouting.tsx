import { useState } from 'react';
import type {
  BuiltinDirectorRouting,
  BuiltinModelRef,
  BuiltinProviderCatalog,
} from '@linetest/contracts';
import { Select, type Send } from '../../shared';
import { effortLabel } from '../agent-settings-helpers';
import { providerModels, type Accounts } from './accounts';
import s from './Providers.module.css';

const levels = (['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const).map(
  (value) => ({ value, label: effortLabel(value) }),
);

function optionsFor(accounts: Accounts, catalog: BuiltinProviderCatalog) {
  return accounts
    .filter((a) => a.enabled && a.apiKeyConfigured)
    .flatMap((a) =>
      providerModels(a, catalog)
        .filter((model) => !a.enabledModelIds.length || a.enabledModelIds.includes(model.id))
        .map((model) => ({
          ref: { providerId: a.id, modelId: model.id },
          model,
          value: JSON.stringify([a.id, model.id]),
          label: a.name + ' / ' + (model.name ?? model.id),
        })),
    );
}

function findModel(pool: ReturnType<typeof optionsFor>, ref: BuiltinModelRef | undefined) {
  return pool.find((m) => m.ref.providerId === ref?.providerId && m.ref.modelId === ref.modelId);
}

/** 从已保存的账号快照派生，不把未保存草稿写进路由。切换主模型时重新检查备用模型归属。 */
export function ModelRouting({
  accounts,
  catalog,
  routing = { visionModel: 'auto' },
  send,
}: {
  accounts: Accounts;
  catalog: BuiltinProviderCatalog;
  routing: BuiltinDirectorRouting | undefined;
  send: Send;
}) {
  const [pending, setPending] = useState(false);
  const pool = optionsFor(accounts, catalog);
  const main = findModel(pool, routing.defaultModel) ?? pool[0];
  const images = pool.filter((m) => m.model.supportsImages);
  const vision = routing.visionModel;
  const visionValue =
    vision === null
      ? 'off'
      : vision === 'auto'
        ? 'auto'
        : (findModel(images, vision)?.value ?? 'missing');
  const fallback = pool
    .filter((m) => m.ref.providerId === main?.ref.providerId && m.value !== main?.value)
    .map((m) => ({ value: m.model.id, label: m.model.name ?? m.model.id }));
  const backup = fallback.find((o) => o.value === routing.sameProviderFallbackModelId)?.value;
  async function save(patch: Partial<BuiltinDirectorRouting>) {
    if (pending) return;
    setPending(true);
    try {
      await send({
        type: 'save_builtin_routing',
        routing: {
          ...routing,
          defaultModel: main && { ...main.ref, thinkingLevel: routing.defaultModel?.thinkingLevel },
          sameProviderFallbackModelId: backup ?? null,
          ...patch,
        },
      });
    } finally {
      setPending(false);
    }
  }
  return (
    <section className={s.card} aria-label="模型分工">
      <strong>模型分工</strong>
      {main ? (
        <div className={s.pair}>
          <div className={s.field}>
            默认主模型
            <Select
              aria-label="默认主模型"
              disabled={pending}
              options={pool}
              value={main.value}
              onChange={(value) => {
                const next = pool.find((m) => m.value === value);
                if (!next || next.value === main.value) return;
                const keep =
                  next.ref.providerId === main.ref.providerId && next.model.id !== backup;
                void save({
                  defaultModel: next.ref,
                  sameProviderFallbackModelId: keep ? (backup ?? null) : null,
                });
              }}
            />
          </div>
          <div className={s.field}>
            默认思考深度
            <Select
              aria-label="默认思考深度"
              disabled={pending || !main.model.reasoning}
              options={levels}
              value={main.model.reasoning ? (routing.defaultModel?.thinkingLevel ?? 'off') : 'off'}
              onChange={(value) =>
                void save({
                  defaultModel: {
                    ...main.ref,
                    thinkingLevel: levels.find((o) => o.value === value)?.value,
                  },
                })
              }
            />
          </div>
          <div className={s.field}>
            视觉辅助模型
            <Select
              aria-label="视觉辅助模型"
              disabled={pending}
              value={visionValue}
              options={[
                { value: 'auto', label: '自动（优先同厂商视觉模型）' },
                ...images,
                { value: 'off', label: '关闭' },
                ...(visionValue === 'missing'
                  ? [{ value: 'missing', label: '原模型不可用', disabled: true }]
                  : []),
              ]}
              onChange={(value) =>
                void save({
                  visionModel:
                    value === 'auto'
                      ? 'auto'
                      : (images.find((o) => o.value === value)?.ref ?? null),
                })
              }
            />
          </div>
          <div className={s.field}>
            同账号备用模型
            <Select
              aria-label="同账号备用模型"
              disabled={pending}
              value={backup ?? ''}
              options={[{ value: '', label: '不启用' }, ...fallback]}
              onChange={(value) => void save({ sameProviderFallbackModelId: value || null })}
            />
          </div>
        </div>
      ) : (
        <small>保存并启用账号后可选择模型。</small>
      )}
      <small>
        主模型不支持看图时，视觉辅助模型会查看抽帧截图，把结果告诉主导演。关闭后将跳过这一步。
      </small>
    </section>
  );
}
