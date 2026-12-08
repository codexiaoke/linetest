import { useState } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { Badge, Button, Disclosure, FieldLabel, TextField } from '../../shared/ui';
import type { Send } from '../../shared/model';
import s from './OnlineMediaPanel.module.css';

type PluginSummary = WorkbenchSnapshot['plugins'][number];

function PluginAction({ plugin, send }: { plugin: PluginSummary; send: Send }) {
  const [pending, setPending] = useState(false);
  const generates = plugin.kind === 'generative_media';
  const ready = plugin.enabled && plugin.configured;
  return (
    <div className={s.plugin}>
      <div className={s.heading}>
        <strong>{plugin.name}</strong>
        <Badge tone={ready ? 'accent' : 'default'}>
          {ready ? '已启用' : plugin.enabled ? '待配置' : '未启用'}
        </Badge>
      </div>
      {ready && (
        <form
          aria-label={plugin.name}
          className={s.form}
          onSubmit={async (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const input = new FormData(form).get('input');
            if (pending || typeof input !== 'string' || !input.trim()) return;
            setPending(true);
            try {
              if (generates) {
                await send({
                  type: 'invoke_plugin_generate_media',
                  pluginId: plugin.id,
                  prompt: input.trim(),
                });
              } else {
                await send({
                  type: 'invoke_plugin_media_search',
                  pluginId: plugin.id,
                  query: input.trim(),
                });
              }
            } finally {
              setPending(false);
            }
          }}
        >
          <FieldLabel>
            {generates ? '生成提示词' : '搜索关键词'}
            <TextField name="input" disabled={pending} required />
          </FieldLabel>
          <Button size="xs" type="submit" disabled={pending}>
            {generates ? '提交生成请求' : '搜索素材'}
          </Button>
        </form>
      )}
    </div>
  );
}

/** 素材搜索与生成共用主进程的插件状态，结果和确认由宿主推送。 */
export function OnlineMediaPanel({
  plugins = [],
  send,
}: {
  plugins?: WorkbenchSnapshot['plugins'] | undefined;
  send: Send;
}) {
  const mediaPlugins = plugins.filter(
    (plugin) => plugin.kind === 'media_source' || plugin.kind === 'generative_media',
  );
  const needsSetup =
    mediaPlugins.some((plugin) => !plugin.enabled || !plugin.configured) ||
    !mediaPlugins.some((plugin) => plugin.kind === 'media_source') ||
    !mediaPlugins.some((plugin) => plugin.kind === 'generative_media');
  return (
    <Disclosure title="在线素材与生成">
      <div className={s.panel}>
        {mediaPlugins.map((plugin) => (
          <PluginAction key={plugin.id} plugin={plugin} send={send} />
        ))}
        {needsSetup && <small>前往「设置 → 扩展插件」启用并配置素材源或生成模型。</small>}
      </div>
    </Disclosure>
  );
}
