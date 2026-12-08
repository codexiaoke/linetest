import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../shared/model';
import { Badge } from '../../shared/ui';
import { PluginConfigCard } from './PluginConfigCard';
import s from './SettingsPage.module.css';

const FALLBACK_PLUGINS = [
  {
    id: 'openai_speech',
    name: 'OpenAI 兼容语音（TTS / ASR）',
    kind: 'speech',
    description: '接入 OpenAI 或兼容服务生成旁白音频与词级时间戳。',
    enabled: false,
    configured: false,
    publicSettings: {},
    hasSecret: false,
    tools: [],
  },
  {
    id: 'local_media_library',
    name: '本地素材库检索',
    kind: 'media_source',
    description: '指定本机素材文件夹，为 ACP 智能体提供只读检索。',
    enabled: false,
    configured: false,
    publicSettings: {},
    hasSecret: false,
    tools: [],
  },
] as const satisfies WorkbenchSnapshot['plugins'];

const PLUGIN_GROUPS = [
  { kind: 'speech', label: '语音对齐' },
  { kind: 'media_source', label: '素材源' },
  { kind: 'generative_media', label: '生成模型' },
  { kind: 'scene_pack', label: '视觉原语包' },
] as const;

/** 配置卡按宿主插件槽位分组，运行时内置科幻包单独提供只读状态。 */
export function PluginSettings({
  plugins,
  send,
}: {
  plugins: WorkbenchSnapshot['plugins'];
  send: Send;
}) {
  const available = plugins.length ? plugins : FALLBACK_PLUGINS;
  return (
    <div className={s.stack}>
      {PLUGIN_GROUPS.map(({ kind, label }) => {
        const group = available.filter((plugin) => plugin.kind === kind);
        const showBuiltin =
          kind === 'scene_pack' && !group.some((p) => p.id === 'cosmic_scifi_pack');
        if (!group.length && !showBuiltin) return null;
        return (
          <section key={kind} className={s.stack} aria-label={label}>
            <h3 className={s.groupHeading}>{label}</h3>
            {group.map((plugin) => (
              <PluginConfigCard key={plugin.id} plugin={plugin} send={send} />
            ))}
            {showBuiltin && (
              <div className={s.card}>
                <div className={s.cardHead}>
                  <strong>科幻原语包</strong>
                  <Badge>内置</Badge>
                </div>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
