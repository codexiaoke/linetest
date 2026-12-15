import { afterEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { fixture } from '../../shared/testing';
import { WorkbenchRoot } from '../DesktopApp';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('WorkbenchRoot 按平台标记 data-windows / data-macos，录屏悬浮条不附加 Windows 顶栏留白', () => {
  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    platform: 'Win32',
  });
  const winHtml = renderToStaticMarkup(
    <WorkbenchRoot snapshot={fixture('base')}>
      <span>ok</span>
    </WorkbenchRoot>,
  );
  expect(winHtml).toContain('data-windows="true"');
  expect(winHtml).not.toContain('data-macos="true"');

  const hudHtml = renderToStaticMarkup(
    <WorkbenchRoot snapshot={fixture('base')} hud>
      <span>ok</span>
    </WorkbenchRoot>,
  );
  expect(hudHtml).not.toContain('data-windows="true"');

  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    platform: 'MacIntel',
  });
  const macHtml = renderToStaticMarkup(
    <WorkbenchRoot snapshot={fixture('base')}>
      <span>ok</span>
    </WorkbenchRoot>,
  );
  expect(macHtml).toContain('data-macos="true"');
  expect(macHtml).not.toContain('data-windows="true"');
});
