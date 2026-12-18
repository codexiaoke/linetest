import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { probeDesktopMediaPermissions } from '../lifecycle.js';
import { resetWorkbenchWindowMocks, startWorkbenchApp } from './workbench-window-harness.js';

afterEach(resetWorkbenchWindowMocks);

function stubPlatform(platform: NodeJS.Platform) {
  vi.stubGlobal(
    'process',
    Object.create(process, {
      platform: { value: platform },
      resourcesPath: { value: tmpdir() },
    }),
  );
}

it.each([
  ['granted', 'granted'],
  ['denied', 'denied'],
  ['restricted', 'denied'],
  ['not-determined', 'not_determined'],
  ['unknown', 'unknown'],
  ['future-status', 'unknown'],
])('macOS 只读麦克风和录屏权限，%s 映射到 %s', (value, expected) => {
  stubPlatform('darwin');
  const preferences = {
    getMediaAccessStatus: vi.fn(() => value),
    askForMediaAccess: vi.fn(),
  };
  expect(probeDesktopMediaPermissions(preferences)).toEqual({
    microphone: expected,
    screenRecording: expected,
  });
  expect(preferences.getMediaAccessStatus.mock.calls).toEqual([['microphone'], ['screen']]);
  expect(preferences.askForMediaAccess).not.toHaveBeenCalled();
});

it('麦克风权限查询异常时仍保留录屏权限，不申请授权', () => {
  stubPlatform('darwin');
  const preferences = {
    getMediaAccessStatus: vi.fn((media: string) => {
      if (media === 'microphone') throw new Error('private');
      return 'granted';
    }),
    askForMediaAccess: vi.fn(),
  };
  expect(probeDesktopMediaPermissions(preferences)).toEqual({
    microphone: 'unknown',
    screenRecording: 'granted',
  });
  expect(preferences.askForMediaAccess).not.toHaveBeenCalled();
});

it.each(['linux', 'win32'] as const)('%s 不调用任何系统权限 API', (platform) => {
  stubPlatform(platform);
  const preferences = { getMediaAccessStatus: vi.fn(), askForMediaAccess: vi.fn() };
  expect(probeDesktopMediaPermissions(preferences)).toEqual({
    microphone: 'unknown',
    screenRecording: 'unknown',
  });
  expect(preferences.getMediaAccessStatus).not.toHaveBeenCalled();
  expect(preferences.askForMediaAccess).not.toHaveBeenCalled();
});

it('正式包从桌面启动入口开启体检并注入随包资源目录和只读权限查询', async () => {
  vi.resetModules();
  stubPlatform('linux');
  const { app, hostOptions } = await startWorkbenchApp(true, { isPackaged: true });
  try {
    const options = hostOptions.mock.calls[0]?.[0];
    expect(options).toMatchObject({
      enableStartupPreflight: true,
      compositionAssetsDir: join(tmpdir(), 'composition'),
      builtinGuidesDir: join(tmpdir(), 'guides'),
    });
    expect(options?.probeMediaPermissions?.(new AbortController().signal)).toEqual({
      microphone: 'unknown',
      screenRecording: 'unknown',
    });
  } finally {
    app.quit();
  }
});
