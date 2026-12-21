import { isValidElement, type ComponentProps, type ReactElement } from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { DesktopRequestSchema, type WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import { SettingsPage } from '../SettingsPage';

vi.mock('react/jsx-dev-runtime', { spy: true });
afterEach(() => vi.restoreAllMocks());

const DEFAULT_SNAPSHOT = fixture('empty');
const CHECKED_AT = '2026-12-08T12:00:00.000Z';

function renderGeneral(snapshot: WorkbenchSnapshot = DEFAULT_SNAPSHOT) {
  const send = vi.fn<Send>(async (request) => {
    expect(DesktopRequestSchema.parse(request)).toEqual(request);
    return true;
  });
  const buttons = vi.spyOn(ui, 'Button').mockClear();
  const switches = vi.spyOn(ui, 'Switch').mockClear();
  const selects = vi.spyOn(ui, 'Select').mockClear();
  const factory = vi.mocked(jsxDEV).mockClear();
  const html = renderToStaticMarkup(
    <MemoryRouter initialEntries={['/settings/general']}>
      <Routes>
        <Route
          path="/settings/:tab"
          element={<SettingsPage snapshot={snapshot} send={send} onBack={vi.fn()} />}
        />
      </Routes>
    </MemoryRouter>,
  );
  const renderedButtons = buttons.mock.calls.map(([props]) => props);
  const renderedSwitches = switches.mock.calls.map(([props]) => props);
  const channel = selects.mock.lastCall?.[0];
  const form = factory.mock.results
    .map(({ value }) => value)
    .find(
      (element): element is ReactElement<ComponentProps<'form'>> =>
        isValidElement<ComponentProps<'form'>>(element) &&
        element.type === 'form' &&
        Boolean(element.props.noValidate),
    );
  return {
    html,
    send,
    channel,
    switchFor: (label: string) => {
      const toggle = renderedSwitches.find((props) => props['aria-label'] === label);
      if (!toggle) throw new Error('缺少开关：' + label);
      return toggle;
    },
    async click(label: string) {
      const button = renderedButtons.find((props) =>
        renderToStaticMarkup(<>{props.children}</>).endsWith(label),
      );
      if (!button?.onClick || button.disabled) throw new Error('无法点击：' + label);
      await Reflect.apply(button.onClick, undefined, [{ currentTarget: { form: null } }]);
    },
    async saveFeed(value: string) {
      if (!form?.props.onSubmit) throw new Error('缺少更新源表单');
      const fields = new FormData();
      fields.set('feedUrl', value);
      vi.spyOn(globalThis, 'FormData').mockImplementation(function () {
        return fields;
      });
      await Reflect.apply(form.props.onSubmit, undefined, [
        { preventDefault: vi.fn(), currentTarget: { reset: vi.fn() } },
      ]);
    },
  };
}

it('设置侧栏包含六个分区，通用页整合外观、提醒、更新与折叠高级选项', () => {
  const { html } = renderGeneral();
  const nav = html.match(/<nav\b[^>]*>(.*?)<\/nav>/)?.[1] ?? '';
  expect(nav.match(/<button\b/g)).toHaveLength(6);
  expect(nav).toMatch(/aria-current="page"[^>]*>.*?<span>通用<\/span>/);
  for (const label of ['AI 导演', '配音', '语音识别', '扩展能力', '快捷键'])
    expect(nav).toContain(label);
  expect(html).toContain('>软件更新</h3>');
  expect(html).toContain('作品库位置');
  expect(html).toContain('~/Movies/Linetest');
  expect(html).toContain('关闭主窗口时保留在菜单栏');
  expect(html).not.toContain('>窗口与提醒</h3>');
  expect(html).toContain('高级选项');
  expect(html).toContain('内置默认');
  expect(html).toContain('~/.linetest/skills/linetest-director');
});

it('作品库位置展示当前解析路径，点击「更改…」发送目录选择请求', async () => {
  const customLibrary = '/Users/example/Videos/Linetest';
  const { html, click, send } = renderGeneral({
    ...DEFAULT_SNAPSHOT,
    projectsDirectory: customLibrary,
  });
  expect(html).toContain('作品库位置');
  expect(html).toContain(customLibrary);
  await click('更改…');
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'choose_projects_directory' });
});

it('系统代理、托盘、通知和自动检查开关写入完整偏好并保留其他字段', async () => {
  const desktopPrefs = {
    ...DEFAULT_SNAPSHOT.desktopPrefs,
    updates: { autoCheck: true, channel: 'beta', feedUrl: 'https://updates.example.test' },
  } as const;
  const { switchFor, send } = renderGeneral({ ...DEFAULT_SNAPSHOT, desktopPrefs });
  const proxy = switchFor('使用系统代理');
  expect(proxy.checked).toBe(true);
  await proxy.onChange(false);
  expect(send).toHaveBeenLastCalledWith({
    type: 'set_desktop_prefs',
    desktopPrefs: { ...desktopPrefs, useSystemProxy: false },
  });
  const tray = switchFor('关闭主窗口时保留在菜单栏');
  expect(tray.checked).toBe(true);
  await tray.onChange(false);
  expect(send).toHaveBeenLastCalledWith({
    type: 'set_desktop_prefs',
    desktopPrefs: { ...desktopPrefs, closeToTray: false },
  });
  for (const [label, key] of [
    ['后台消息提醒', 'enabled'],
    ['AI 制作完成与确认', 'onDirectorEvent'],
    ['视频导出完成', 'onExportDone'],
    ['发现新版本', 'onUpdateAvailable'],
  ] as const) {
    const toggle = switchFor(label);
    expect(toggle.disabled).toBe(false);
    await toggle.onChange(false);
    expect(send).toHaveBeenLastCalledWith({
      type: 'set_desktop_prefs',
      desktopPrefs: {
        ...desktopPrefs,
        notifications: { ...desktopPrefs.notifications, [key]: false },
      },
    });
  }
  await switchFor('启动时自动检查更新').onChange(false);
  expect(send).toHaveBeenLastCalledWith({
    type: 'set_desktop_prefs',
    desktopPrefs: { ...desktopPrefs, updates: { ...desktopPrefs.updates, autoCheck: false } },
  });
});

it('关闭通知总开关后保留分类值并禁用三个分类开关', () => {
  const { desktopPrefs } = DEFAULT_SNAPSHOT;
  const { switchFor } = renderGeneral({
    ...DEFAULT_SNAPSHOT,
    desktopPrefs: {
      ...desktopPrefs,
      notifications: { ...desktopPrefs.notifications, enabled: false },
    },
  });
  expect(switchFor('后台消息提醒')).toMatchObject({ checked: false, disabled: false });
  for (const label of ['AI 制作完成与确认', '视频导出完成', '发现新版本'])
    expect(switchFor(label)).toMatchObject({ checked: true, disabled: true });
});

it('高级选项内的导演技能模块显示目录、主题、自定义技能和回退原因，并触发宿主操作', async () => {
  const { html, click, send } = renderGeneral({
    ...DEFAULT_SNAPSHOT,
    skillsState: {
      overridesDir: '/synthetic/director',
      overriddenTopics: ['timing_audio'],
      customSkills: ['片头动效'],
      errors: ['layout_qa.md 格式错误'],
      lastReloadedAt: CHECKED_AT,
    },
  });
  for (const label of [
    '/synthetic/director',
    '已覆写 1 项 / 1 个自定义',
    'timing_audio',
    '片头动效',
    '部分导演技能或提示词未能加载',
    'layout_qa.md 格式错误',
  ])
    expect(html).toContain(label);
  expect(html).toContain('data-tone="warning" role="alert"');
  await click('重新加载技能');
  await click('打开技能目录');
  expect(send.mock.calls.flat()).toEqual([
    { type: 'reload_director_skills' },
    { type: 'open_skills_directory' },
  ]);
});

it('空闲时仅显示当前版本号不堆状态词，点击检查更新向宿主发起检查', async () => {
  const { html, click, send } = renderGeneral({ ...DEFAULT_SNAPSHOT, appVersion: '0.1.0' });
  expect(html).toContain('>v0.1.0<');
  expect(html).not.toContain('>空闲<');
  await click('检查更新');
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'check_for_updates' });
});

it.each([
  [{ status: 'checking' }, '检查中'],
  [
    { status: 'up_to_date', checkedAt: CHECKED_AT, source: 'github', latestVersion: '0.1.0' },
    '已是最新',
  ],
  [{ status: 'error', checkedAt: CHECKED_AT, message: '无法连接更新源' }, '检查失败'],
] as const)('显示更新状态 $0.status', (updateState, label) => {
  const { html } = renderGeneral({ ...DEFAULT_SNAPSHOT, updateState });
  expect(html).toContain(`>${label}<`);
  if (updateState.status === 'checking')
    expect(html).toMatch(/<button(?=[^>]*\bdisabled="")[^>]*>.*?检查中…<\/button>/);
  if (updateState.status === 'error') expect(html).toContain(updateState.message);
});

it('发现新版本时清洗 Markdown 符号并展示下载入口', async () => {
  const { html, click, send } = renderGeneral({
    ...DEFAULT_SNAPSHOT,
    updateState: {
      status: 'available',
      checkedAt: CHECKED_AT,
      source: 'github',
      latestVersion: '0.2.0',
      releaseNotes: '## 新版本\n新增 **技能热加载** 与 `高速导出`。',
      publishedAt: CHECKED_AT,
      downloadUrl: 'https://updates.example.test/linetest.dmg',
      canAutoInstall: false,
    },
  });
  expect(html).toContain('aria-description="有新版本可下载"');
  expect(html).toContain('有新版本 v0.2.0');
  expect(html).toContain('新增 技能热加载 与 高速导出。');
  expect(html).not.toContain('## 新版本');
  expect(html).not.toContain('**技能热加载**');
  await click('前往下载新版本');
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'open_update_download' });
});

it('更新渠道与 HTTPS 更新源在高级选项中独立保存，恢复默认清除已配置的地址', async () => {
  const { desktopPrefs } = DEFAULT_SNAPSHOT;
  const { channel, send, saveFeed } = renderGeneral();
  expect(channel?.options).toEqual([
    { value: 'stable', label: '稳定版' },
    { value: 'beta', label: '尝鲜版' },
  ]);
  await channel?.onChange?.('beta');
  expect(send).toHaveBeenLastCalledWith({
    type: 'set_desktop_prefs',
    desktopPrefs: { ...desktopPrefs, updates: { ...desktopPrefs.updates, channel: 'beta' } },
  });
  const feedUrl = 'https://updates.example.test/release/';
  await saveFeed(` ${feedUrl} `);
  const next = { ...desktopPrefs, updates: { ...desktopPrefs.updates, feedUrl } };
  expect(send).toHaveBeenLastCalledWith({ type: 'set_desktop_prefs', desktopPrefs: next });
  const configured = renderGeneral({ ...DEFAULT_SNAPSHOT, desktopPrefs: next });
  expect(configured.html).toContain(`value="${feedUrl}"`);
  await configured.click('恢复默认');
  expect(configured.send).toHaveBeenCalledExactlyOnceWith({
    type: 'set_desktop_prefs',
    desktopPrefs,
  });
  await configured.saveFeed('  ');
  expect(configured.send).toHaveBeenLastCalledWith({ type: 'set_desktop_prefs', desktopPrefs });
});

it.each(['http://updates.example.test', 'https://name:secret@updates.example.test', 'https://'])(
  '拒绝不合法的更新源 %s',
  async (feedUrl) => {
    const { saveFeed, send } = renderGeneral();
    await saveFeed(feedUrl);
    expect(send).not.toHaveBeenCalled();
  },
);
