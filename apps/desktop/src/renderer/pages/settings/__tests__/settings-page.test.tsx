import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { fixture } from '../../../shared/testing';
import { MemoryRouter, Routes, Route } from 'react-router';
import { SettingsPage } from '../SettingsPage';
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
  ['appearance', ['工作台外观', '暗黑科技', '白天明亮', '跟随系统', '成片配色']],
  ['agent', ['智能体通道', 'role="combobox"', '自动探测', '未连接', '本地安全边界']],
  ['export', ['H.264 MP4', '⌘/Ctrl+Z', '⌘/Ctrl+Shift+Z', '⌘/Ctrl+B', 'Space', '← / →']],
  ['plugins', ['扩展插件', '素材源', '语音对齐', '视觉原语包', '内置']],
] as const)('%s 分区显示可用设置或规划说明', (tab, items) => {
  const html = markup(tab);
  for (const item of items) expect(html).toContain(item);
});

it('图库和生成插件显示公开配置与空白密码框，科幻原语包只显示状态', () => {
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
      hasSecret: true,
      publicSettings: {
        baseUrl: 'https://stock.example.test',
        apiKey: 'synthetic-secret-pexels',
      },
    },
    { ...common, id: 'cosmic_scifi_pack', name: '科幻原语包', kind: 'scene_pack' },
  ]);
  const html = markup('plugins', { ...fixture('empty'), plugins });
  for (const text of [
    '生成模型',
    'https://images.example.test/v1',
    'image-model',
    '1536x1024',
    '素材源',
    'https://stock.example.test',
    '视觉原语包',
    '科幻原语包',
    '已保存，留空沿用',
  ])
    expect(html).toContain(text);
  expect(html.match(/type="password"/g)).toHaveLength(2);
  expect(html.match(/<form\b/g)).toHaveLength(2);
  expect(html).not.toContain('synthetic-secret-');
  expect(html).not.toContain('启用 科幻原语包');
});
it('自动探测模式显示宿主握手得到的通道及会话', () => {
  const snapshot = fixture('base');
  const html = markup('agent', {
    ...snapshot,
    session: {
      ...snapshot.session,
      connection: { status: 'ready', sessionId: 'live-session', agentId: 'pi' },
    },
  });
  expect(html).toContain('活跃通道 · pi');
  expect(html).toContain('live-session');
});

it('导出设置回显可选 FFmpeg 路径并提供清空入口', () => {
  const snapshot = { ...fixture('empty'), ffmpegPath: '/synthetic/bin/ffmpeg' };
  const html = markup('export', snapshot);
  expect(html).toContain('纯 LGPL FFmpeg 路径（可选）');
  expect(html).toContain('value="/synthetic/bin/ffmpeg"');
  expect(html).toContain('清空路径');
});
