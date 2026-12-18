import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { Button } from '../../../shared/ui';
import { PluginConfigCard } from '../PluginConfigCard';
import s from '../SettingsPage.module.css';
import f from '../SettingsForms.module.css';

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
    description: '按画幅搜索高清图片与视频',
    enabled: false,
    configured: false,
    publicSettings: {},
    hasSecret: false,
    tools: [],
  },
  {
    id: 'wikimedia_commons_media',
    name: 'Wikimedia 公共参考图',
    kind: 'media_source',
    description: '免密钥搜索历史照片、人物、地图和科普图片',
    enabled: true,
    configured: true,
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
] as const satisfies WorkbenchSnapshot['plugins'];

const PLUGIN_ORDER: Record<string, number> = {
  openai_image_gen: 1,
  pexels_stock_media: 2,
  wikimedia_commons_media: 3,
  local_media_library: 4,
};

/** 只统计可开关的扩展能力。配音与识别由各自的设置页管理。 */
export function settingsPlugins(
  plugins: WorkbenchSnapshot['plugins'],
): WorkbenchSnapshot['plugins'] {
  const source = plugins.length ? plugins : FALLBACK_PLUGINS;
  return source
    .filter(
      (plugin) =>
        plugin.kind !== 'scene_pack' && plugin.id !== 'mcp_speech' && plugin.id !== 'openai_speech',
    )
    .toSorted((a, b) => (PLUGIN_ORDER[a.id] ?? 99) - (PLUGIN_ORDER[b.id] ?? 99));
}

/** 扩展能力列表默认收起表单，旧语音入口只提供跳转。 */
export function PluginSettings({
  plugins,
  send,
  migrationWarning,
  onOpenRecognitionSettings,
  onOpenSpeechSettings,
}: {
  plugins: WorkbenchSnapshot['plugins'];
  send: Send;
  migrationWarning?: string | undefined;
  onOpenRecognitionSettings: () => void;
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
      <aside className={f.speechRedirectCard} aria-label="语音识别设置入口">
        <div className={f.speechRedirectBody}>
          <strong>语音转字幕对齐 已移至「语音识别」</strong>
        </div>
        <Button size="sm" variant="subtle" onClick={onOpenRecognitionSettings}>
          前往语音识别
        </Button>
      </aside>
      <aside className={f.speechRedirectCard} aria-label="配音服务配置入口说明">
        <div className={f.speechRedirectBody}>
          <strong>本地语音克隆已统一至「配音」</strong>
          <p className={s.cardDesc}>可以在「配音」里管理和试听本机与云端的声音。</p>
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
