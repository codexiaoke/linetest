import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { fixture } from '../../../shared/testing';
import { MemoryRouter, Routes, Route } from 'react-router';
import { SettingsPage } from '../SettingsPage';
import type { WorkbenchSnapshot } from '@linetest/contracts';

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
  ['plugins', ['尚未开放安装', '素材源', '生成模型', '语音对齐', '视觉原语包']],
] as const)('%s 分区显示可用设置或规划说明', (tab, items) => {
  const html = markup(tab);
  for (const item of items) expect(html).toContain(item);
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
