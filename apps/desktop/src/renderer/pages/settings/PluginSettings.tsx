import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../shared/model';
import { Button } from '../../shared/ui';
import { PluginConfigCard } from './PluginConfigCard';
import s from './SettingsPage.module.css';
import f from './SettingsForms.module.css';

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
};

/** 过滤内置只读视觉包与已统一至语音配置档的旧 mcp_speech 条目，仅展示可开关的扩展能力。 */
export function settingsPlugins(
  plugins: WorkbenchSnapshot['plugins'],
): WorkbenchSnapshot['plugins'] {
  const source = plugins.length ? plugins : FALLBACK_PLUGINS;
  return source
    .filter((plugin) => plugin.kind !== 'scene_pack' && plugin.id !== 'mcp_speech')
    .toSorted((a, b) => (PLUGIN_ORDER[a.id] ?? 99) - (PLUGIN_ORDER[b.id] ?? 99));
}

/** 极简扩展能力列表：默认收起表单，本地 MCP 与云端配音统一指向「配音」设置页。 */
export function PluginSettings({
  plugins,
  send,
  migrationWarning,
  onOpenSpeechSettings,
}: {
  plugins: WorkbenchSnapshot['plugins'];
  send: Send;
  migrationWarning?: string | undefined;
  onOpenSpeechSettings?: () => void;
}) {
  return (
    <div className={s.stack}>
      {migrationWarning && (
        <div role="alert" className={f.migrationWarning}>
          <strong>旧版配音配置迁移提示</strong>
          {migrationWarning}
        </div>
      )}
      {plugins.map((plugin) => (
        <PluginConfigCard key={plugin.id} plugin={plugin} send={send} />
      ))}
      <aside className={f.speechRedirectCard} aria-label="配音服务配置入口说明">
        <div className={f.speechRedirectBody}>
          <strong>本地语音克隆 (MCP) 已统一至「配音」</strong>
          <p className={s.cardDesc}>
            本地 MCP 语音与各类云端配音均在「设置 → 配音」通过语音配置档统一管理与试听。
          </p>
        </div>
        {onOpenSpeechSettings && (
          <Button size="sm" variant="subtle" onClick={onOpenSpeechSettings}>
            前往配音设置
          </Button>
        )}
      </aside>
    </div>
  );
}
