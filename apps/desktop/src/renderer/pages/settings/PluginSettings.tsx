import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../shared/model';
import { PluginConfigCard } from './PluginConfigCard';
import s from './SettingsPage.module.css';

const FALLBACK_PLUGINS = [
  {
    id: 'openai_image_gen',
    name: 'AI 配图生成',
    kind: 'generative_media',
    description: '根据分镜描述自动生成配图',
    enabled: false,
    configured: false,
    publicSettings: {},
    hasSecret: false,
    tools: [],
  },
  {
    id: 'pexels_stock_media',
    name: 'Pexels 免费素材',
    kind: 'media_source',
    description: '搜索免版权高清图片与视频片段',
    enabled: false,
    configured: false,
    publicSettings: {},
    hasSecret: false,
    tools: [],
  },
  {
    id: 'local_media_library',
    name: '本地素材文件夹',
    kind: 'media_source',
    description: '检索电脑里已有的图片与视频素材',
    enabled: false,
    configured: false,
    publicSettings: {},
    hasSecret: false,
    tools: [],
  },
  {
    id: 'openai_speech',
    name: '语音转字幕对齐',
    kind: 'speech',
    description: '为口播录音自动生成字幕时间戳',
    enabled: false,
    configured: false,
    publicSettings: {},
    hasSecret: false,
    tools: [],
  },
] as const satisfies WorkbenchSnapshot['plugins'];

const PLUGIN_ORDER: Record<string, number> = {
  openai_image_gen: 1,
  pexels_stock_media: 2,
  local_media_library: 3,
  openai_speech: 4,
  mcp_speech: 5,
};

/** 过滤内置只读视觉包，仅向用户展示可开关和配置的扩展能力。 */
export function settingsPlugins(
  plugins: WorkbenchSnapshot['plugins'],
): WorkbenchSnapshot['plugins'] {
  const source = plugins.length ? plugins : FALLBACK_PLUGINS;
  return source
    .filter((plugin) => plugin.kind !== 'scene_pack')
    .toSorted((a, b) => (PLUGIN_ORDER[a.id] ?? 99) - (PLUGIN_ORDER[b.id] ?? 99));
}

/** 极简扩展能力列表：默认收起表单，点击「配置」或首次开启时按需展开。 */
export function PluginSettings({
  plugins,
  send,
}: {
  plugins: WorkbenchSnapshot['plugins'];
  send: Send;
}) {
  return (
    <div className={s.stack}>
      {plugins.map((plugin) => (
        <PluginConfigCard key={plugin.id} plugin={plugin} send={send} />
      ))}
    </div>
  );
}
