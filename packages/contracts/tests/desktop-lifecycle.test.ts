import { expect, it } from 'vitest';
import {
  AbsolutePathSchema,
  AppConfigSchema,
  AppUpdateSourceSchema,
  AppUpdateStateSchema,
  DEFAULT_DESKTOP_PREFS,
  DesktopRequestSchema,
  DirectorSkillsStateSchema,
  isTemporaryProjectPath,
  SafeHttpsUrlSchema,
  WorkbenchSnapshotSchema,
  type DesktopRequest,
} from '../src/index.js';
import { emptySnapshot } from './fixtures.js';

const defaultPrefs = {
  closeToTray: true,
  useSystemProxy: true,
  notifications: {
    enabled: true,
    onDirectorEvent: true,
    onExportDone: true,
    onUpdateAvailable: true,
  },
  updates: { autoCheck: true, channel: 'stable', feedUrl: null },
};
const emptySkills = {
  overridesDir: '',
  overriddenTopics: [],
  customSkills: [],
  lastReloadedAt: null,
  errors: [],
};
const downloadUrl = 'https://updates.example.com/releases/Linetest.dmg';

it('旧配置保留原偏好并填充独立的桌面默认值', () => {
  const legacy = { uiTheme: 'light', recentWorks: [{ path: '/lesson', title: '测试作品' }] };
  const config = AppConfigSchema.parse(legacy);
  expect(config).toMatchObject({ ...legacy, desktopPrefs: defaultPrefs });

  config.desktopPrefs.notifications.enabled = false;
  const defaults = DEFAULT_DESKTOP_PREFS();
  defaults.updates.channel = 'beta';
  expect(DEFAULT_DESKTOP_PREFS()).toEqual(defaultPrefs);
  expect(AppConfigSchema.parse(legacy).desktopPrefs).toEqual(defaultPrefs);
});

it('桌面偏好填充部分字段并拒绝未知字段与更新渠道', () => {
  expect(
    AppConfigSchema.parse({
      desktopPrefs: { notifications: { onExportDone: false }, updates: { channel: 'beta' } },
    }).desktopPrefs,
  ).toEqual({
    ...defaultPrefs,
    notifications: { ...defaultPrefs.notifications, onExportDone: false },
    updates: { ...defaultPrefs.updates, channel: 'beta' },
  });
  for (const desktopPrefs of [
    { unexpected: true },
    { useSystemProxy: 'false' },
    { notifications: { unknownEvent: true } },
    { updates: { channel: 'nightly' } },
    { updates: { feedUrl: 'http://updates.example.com' } },
  ]) {
    expect(AppConfigSchema.safeParse({ desktopPrefs }).success).toBe(false);
  }
});

it('更新地址接受有效 HTTPS，拒绝非 HTTPS、无效地址和内嵌凭据', () => {
  expect(SafeHttpsUrlSchema.parse(downloadUrl)).toBe(downloadUrl);
  expect(SafeHttpsUrlSchema.parse('HTTPS://example.com:443/update?q=1')).toBe(
    'HTTPS://example.com:443/update?q=1',
  );
  for (const url of [
    'http://example.com',
    'file:///tmp/update',
    'javascript:alert(1)',
    '//example.com/update',
    'https:example.com',
    'https:///example.com',
    'https://',
    'https://exa mple.com',
    'https://user@example.com',
    'https://:secret@example.com',
    'https://user:secret@example.com',
  ]) {
    expect(SafeHttpsUrlSchema.safeParse(url).success, url).toBe(false);
  }
});

it('更新状态按阶段区分字段，通过同一 HTTPS 规则校验下载和发布页', () => {
  const checkedAt = '2026-12-09T08:00:00Z';
  const latest = { checkedAt, source: 'github', latestVersion: '0.1.1' };
  const available = {
    ...latest,
    status: 'available',
    source: 'generic',
    publishedAt: checkedAt,
    releaseNotes: '修复测试问题',
    downloadUrl,
    releasePageUrl: 'https://updates.example.com/releases',
    canAutoInstall: false,
  };
  expect(AppUpdateSourceSchema.options).toEqual(['github', 'generic']);
  for (const state of [
    { status: 'idle' },
    { status: 'checking' },
    { status: 'checking', checkedAt },
    { ...latest, status: 'up_to_date' },
    available,
    { status: 'error', checkedAt, message: '连接失败' },
  ]) {
    expect(AppUpdateStateSchema.parse(state)).toEqual(state);
  }
  for (const state of [
    { status: 'idle', checkedAt },
    { status: 'checking', source: 'github' },
    { ...latest, status: 'up_to_date', latestVersion: '' },
    { ...available, downloadUrl: 'https://key@example.com' },
    { ...available, releasePageUrl: 'http://example.com' },
    { ...available, canAutoInstall: undefined },
    { ...available, source: 'unknown' },
    { status: 'error', message: '连接失败' },
    { status: 'error', checkedAt, message: '' },
  ]) {
    expect(AppUpdateStateSchema.safeParse(state).success).toBe(false);
  }
});

it('导演技能状态填充默认列表、校验非空覆盖名称及新增技能名', () => {
  expect(DirectorSkillsStateSchema.parse({ overridesDir: '' })).toEqual(emptySkills);
  const state = {
    overridesDir: '/synthetic/skills',
    overriddenTopics: ['workflow', 'timing_audio'],
    customSkills: ['自定义工作流'],
    lastReloadedAt: '2026-12-09T08:00:00Z',
    errors: ['读取失败'],
  };
  expect(DirectorSkillsStateSchema.parse(state)).toEqual(state);
  for (const input of [
    {},
    { ...state, overriddenTopics: [''] },
    { ...state, customSkills: [''] },
    { ...state, lastReloadedAt: '' },
    { ...state, extra: true },
  ]) {
    expect(DirectorSkillsStateSchema.safeParse(input).success).toBe(false);
  }
});

it('旧快照补齐版本、桌面偏好、更新与技能空态并冻结新增字段', () => {
  const snapshot = WorkbenchSnapshotSchema.parse(emptySnapshot);
  expect(snapshot).toMatchObject({
    appVersion: '0.1.0',
    desktopPrefs: defaultPrefs,
    updateState: { status: 'idle' },
    skillsState: emptySkills,
  });
  expect(Object.isFrozen(snapshot.desktopPrefs.notifications)).toBe(true);
  expect(Object.isFrozen(snapshot.skillsState.overriddenTopics)).toBe(true);
  const next = WorkbenchSnapshotSchema.parse(emptySnapshot);
  expect(next.desktopPrefs.notifications).not.toBe(snapshot.desktopPrefs.notifications);
  expect(next.skillsState.overriddenTopics).not.toBe(snapshot.skillsState.overriddenTopics);
});

it('桌面请求填充部分偏好并且严格校验新增的五种操作', () => {
  const partial = {
    type: 'set_desktop_prefs',
    desktopPrefs: { closeToTray: false, updates: { feedUrl: downloadUrl } },
  } satisfies DesktopRequest;
  expect(DesktopRequestSchema.parse(partial)).toEqual({
    type: 'set_desktop_prefs',
    desktopPrefs: {
      ...defaultPrefs,
      closeToTray: false,
      updates: { ...defaultPrefs.updates, feedUrl: downloadUrl },
    },
  });
  for (const request of [
    { type: 'check_for_updates' },
    { type: 'open_update_download' },
    { type: 'open_update_download', url: downloadUrl },
    { type: 'reload_director_skills' },
    { type: 'open_skills_directory' },
  ] satisfies DesktopRequest[]) {
    expect(DesktopRequestSchema.parse(request)).toEqual(request);
    expect(DesktopRequestSchema.safeParse({ ...request, extra: true }).success).toBe(false);
  }
  for (const request of [
    { type: 'set_desktop_prefs' },
    { ...partial, extra: true },
    { type: 'set_desktop_prefs', desktopPrefs: { closeToTray: 'true' } },
    { type: 'open_update_download', url: 'file:///tmp/update' },
    { type: 'open_update_download', url: 'https://token@example.com/update' },
    { type: 'choose_projects_directory', directory: '/Users/example/Movies/Linetest' },
  ]) {
    expect(DesktopRequestSchema.safeParse(request).success).toBe(false);
  }
  expect(DesktopRequestSchema.parse({ type: 'choose_projects_directory' })).toEqual({
    type: 'choose_projects_directory',
  });
});

it('isTemporaryProjectPath 准确识别系统临时目录前缀并放行普通路径', () => {
  for (const tempPath of [
    '/tmp',
    '/tmp/',
    '/tmp/demo-work',
    '/tmp//nested/work',
    '/private/tmp',
    '/private/tmp/',
    '/private/tmp/demo-work',
    '/var/folders/ab/cd1234/T/demo',
    '/private/var/folders/ab/cd1234/T/demo',
  ]) {
    expect(isTemporaryProjectPath(tempPath), tempPath).toBe(true);
  }
  for (const normalPath of [
    '',
    'tmp/demo',
    'private/tmp/demo',
    '/tmp-backup/demo',
    '/tmp2/demo',
    '/private/tmp-backup/demo',
    '/var/folders-archive/demo',
    '/private/var/folders2/demo',
    '/Users/example/tmp/demo',
    '/Users/example/Movies/Linetest',
    '/Users/example/Movies/Linetest/episode-1',
  ]) {
    expect(isTemporaryProjectPath(normalPath), normalPath).toBe(false);
  }
});

it('作品库目录偏好仅接受合法绝对路径，快照缺省填充空字符串', () => {
  const validPath = '/Users/example/Movies/Linetest';
  expect(AbsolutePathSchema.parse(validPath)).toBe(validPath);
  expect(AppConfigSchema.parse({ projectsDirectory: validPath }).projectsDirectory).toBe(validPath);
  expect(AppConfigSchema.parse({}).projectsDirectory).toBeUndefined();
  for (const invalid of ['', 'Movies/Linetest', './relative', '/tmp/a\u0000b']) {
    expect(AppConfigSchema.safeParse({ projectsDirectory: invalid }).success, invalid).toBe(false);
  }
  expect(WorkbenchSnapshotSchema.parse(emptySnapshot).projectsDirectory).toBe('');
  expect(
    WorkbenchSnapshotSchema.parse({ ...emptySnapshot, projectsDirectory: validPath })
      .projectsDirectory,
  ).toBe(validPath);
});
