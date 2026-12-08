import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../shared/model';
import { PuzzleIcon } from '@hugeicons/core-free-icons';
import { Icon } from '../../shared/ui';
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

const BUILTIN_PACK = {
  id: 'cosmic_scifi_pack',
  name: '科幻原语包',
  kind: 'scene_pack',
  description: '成片运行时内置的宇宙科幻原语包。',
  enabled: true,
  configured: true,
  publicSettings: {},
  hasSecret: false,
  tools: [],
} as const satisfies WorkbenchSnapshot['plugins'][number];

/** 列表与计数共用同一份可见插件数据，快照缺省时保留内置入口。 */
export function settingsPlugins(
  plugins: WorkbenchSnapshot['plugins'],
): WorkbenchSnapshot['plugins'] {
  const available = plugins.length ? plugins : FALLBACK_PLUGINS;
  return available.some((plugin) => plugin.id === BUILTIN_PACK.id)
    ? available
    : [...available, BUILTIN_PACK];
}

/** 配置卡按宿主插件槽位分组，成片运行时的内置原语包保持只读。 */
export function PluginSettings({
  plugins,
  enabledCount,
  send,
}: {
  plugins: WorkbenchSnapshot['plugins'];
  enabledCount: number;
  send: Send;
}) {
  return (
    <div className={s.stack}>
      <div className={s.card}>
        <div className={s.headingWithIcon}>
          <span className={s.iconTile}>
            <Icon icon={PuzzleIcon} size={18} />
          </span>
          <div>
            <strong>
              已启用 {enabledCount} / {plugins.length} 项
            </strong>
            <p className={s.cardDesc}>插件配置保存在本机 config.json，不会进入作品目录。</p>
          </div>
        </div>
      </div>
      {PLUGIN_GROUPS.map(({ kind, label }) => {
        const group = plugins.filter((plugin) => plugin.kind === kind);
        if (!group.length) return null;
        return (
          <section key={kind} className={s.stack} aria-label={label}>
            <h3 className={s.groupHeading}>{label}</h3>
            {group.map((plugin) => (
              <PluginConfigCard key={plugin.id} plugin={plugin} send={send} />
            ))}
          </section>
        );
      })}
    </div>
  );
}
