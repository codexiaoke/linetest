import { expect, it, vi } from 'vitest';
import * as ui from '../../../shared/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { fixture } from '../../../shared/testing';
import { MemoryRouter, Routes, Route } from 'react-router';
import { SettingsPage } from '../SettingsPage';
import { PluginConfigCard } from '../PluginConfigCard';
import { settingsPlugins } from '../sections/PluginSettings';
import { PluginStatusSummarySchema, type WorkbenchSnapshot } from '@linetest/contracts';

function markup(tab: string, snapshot: WorkbenchSnapshot = fixture('empty')) {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={['/settings/' + tab]}>
      <Routes>
        <Route
          path="/settings/:tab"
          element={<SettingsPage snapshot={snapshot} send={async () => true} onBack={() => {}} />}
        />
      </Routes>
    </MemoryRouter>,
  );
}

it.each([
  [
    'general',
    ['通用', '深色', '浅色', '跟随系统', '关闭主窗口时保留在菜单栏', '软件更新', '高级选项'],
  ],
  [
    'agent',
    [
      'AI 导演',
      '创作就绪状态',
      'Linetest 内置 AI 导演',
      'Linetest',
      '协作方式',
      '自动模式',
      '开发者选项：接入本机外部 AI 工具 (CLI / ACP)',
      '自定义启动命令',
    ],
  ],
  ['shortcuts', ['快捷键', '播放与预览', '⌘/Ctrl+Z', '⌘/Ctrl+Shift+Z', '⌘/Ctrl+B', 'Space']],
  [
    'plugins',
    [
      '扩展能力',
      'AI 配图生成',
      'Pexels 免费素材',
      'Wikimedia 公共参考图',
      '本地素材文件夹',
      '配置',
    ],
  ],
] as const)('%s 分区展示精简 C 端设置且不铺陈底层说明', (tab, items) => {
  const html = markup(tab);
  for (const item of items) expect(html).toContain(item);
  expect(html).not.toContain('config.json');
  expect(html).not.toContain('本地安全边界');
  expect(html).not.toContain('界面主题与成片画面严格隔离');
});

it.each([
  ['dark', '深色'],
  ['light', '浅色'],
] as const)('通用页外观仅提供三张预览卡，并高亮当前 %s 外观', (theme, label) => {
  const html = markup('general', fixture('empty', theme));
  expect(html.match(/aria-pressed="/g)).toHaveLength(3);
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  expect(html).toMatch(new RegExp('aria-pressed="true"[^>]*>(?:(?!</button>).)*' + label));
});

it('扩展能力默认收起表单、过滤只读视觉原语包且绝不泄漏密钥', () => {
  const common = { description: '', enabled: true, configured: true };
  const plugins = PluginStatusSummarySchema.array().parse([
    {
      ...common,
      id: 'openai_image_gen',
      name: 'OpenAI 图像生成',
      kind: 'generative_media',
      hasSecret: true,
      publicSettings: {
        baseUrl: 'https://images.example.test/v1',
        model: 'image-model',
        size: '1536x1024',
        apiKey: 'synthetic-secret-openai',
      },
    },
    {
      ...common,
      id: 'pexels_stock_media',
      name: 'Pexels 图库',
      kind: 'media_source',
      enabled: false,
      hasSecret: true,
      publicSettings: {
        baseUrl: 'https://stock.example.test',
        apiKey: 'synthetic-secret-pexels',
      },
    },
    { ...common, id: 'cosmic_scifi_pack', name: '科幻原语包', kind: 'scene_pack' },
    { ...common, id: 'openai_speech', name: '语音转字幕对齐', kind: 'speech' },
    { ...common, id: 'mcp_speech', name: '本地 MCP 语音', kind: 'speech' },
  ]);
  const html = markup('plugins', {
    ...fixture('empty'),
    plugins,
    speechMigrationWarning: '旧版「本地 MCP 语音」配置缺少启动命令，未能自动迁移。',
  });
  expect(html).toContain('AI 配图生成');
  expect(html).toContain('Pexels 免费素材');
  expect(html).not.toContain('科幻原语包');
  expect(html).not.toContain('启用 本地语音克隆');
  expect(html).toContain('本地语音克隆已统一至「配音」');
  expect(html).toContain('语音转字幕对齐 已移至「语音识别」');
  expect(html).toContain('前往语音识别');
  expect(html).not.toContain('启用 语音转字幕对齐');
  expect(html).toContain('前往配音设置');
  expect(html).toContain('旧版配音配置迁移提示');
  expect(html).toContain('未能自动迁移');
  expect(html).not.toContain('synthetic-secret-');
  // 默认收起表单，保持卡片列表清爽。
  expect(html.match(/<form\b/g)).toBeNull();
  const firstPlugin = plugins[0];
  if (!firstPlugin) throw new Error('缺少测试插件');
  const card = renderToStaticMarkup(
    <PluginConfigCard plugin={firstPlugin} send={async () => true} />,
  );
  expect(card).toContain('aria-expanded="false"');
  expect(card).not.toContain('synthetic-secret-');
});

it('Wikimedia 默认免密钥就绪，开关只提交启停状态，不提供配置表单', () => {
  const plugin = settingsPlugins([])[2];
  if (plugin?.id !== 'wikimedia_commons_media') throw new Error('图库排序错误');
  expect(plugin.enabled).toBe(true);
  const switches = vi.spyOn(ui, 'Switch');
  const send = vi.fn(async () => true);
  try {
    for (const enabled of [true, false]) {
      const card = renderToStaticMarkup(
        <PluginConfigCard plugin={{ ...plugin, enabled }} send={send} />,
      );
      expect(card.includes('免密钥已就绪')).toBe(enabled);
      expect(card).not.toMatch(/配置|待填写密钥|<form/);
      const toggle = switches.mock.lastCall?.[0];
      expect(toggle?.checked).toBe(enabled);
      toggle?.onChange(!enabled);
      expect(send).toHaveBeenLastCalledWith({
        type: 'configure_plugin',
        pluginId: plugin.id,
        enabled: !enabled,
        settings: {},
      });
    }
  } finally {
    switches.mockRestore();
  }
});

it('AI 导演已连接时在状态胶囊展示活跃助手，不暴露底层会话 UUID', () => {
  const snapshot = fixture('base');
  const html = markup('agent', {
    ...snapshot,
    session: {
      ...snapshot.session,
      connection: { status: 'ready', sessionId: 'live-session-uuid', agentId: 'pi' },
    },
  });
  expect(html).toContain('已连接 · Pi');
  expect(html).not.toContain('live-session-uuid');
});

it('自定义 FFmpeg 路径收纳于通用页高级选项，支持回显与恢复自动探测', () => {
  const snapshot = { ...fixture('empty'), ffmpegPath: '/synthetic/bin/ffmpeg' };
  const html = markup('general', snapshot);
  expect(html).toContain('自定义编码器 (FFmpeg)');
  expect(html).toContain('value="/synthetic/bin/ffmpeg"');
  expect(html).toContain('恢复自动');
  expect(html).toContain('已自定义');
  expect(markup('general')).toContain('自动探测');
});
