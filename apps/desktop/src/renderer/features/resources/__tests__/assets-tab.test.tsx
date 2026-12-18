import { expect, it, vi } from 'vitest';
import { AssetsTab } from '../tabs/AssetsTab';
import { renderActions, resourceProps } from './resource-fixture';

it('空素材库导入只登记素材，也可触发拍演示', ({ onTestFinished }) => {
  vi.stubGlobal('navigator', { platform: 'MacIntel' });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const props = resourceProps();
  const onOpenCapture = vi.fn();
  const view = { ...props.view, work: { ...props.view.work, tracks: [] } };
  const { html, click } = renderActions(
    <AssetsTab {...props} view={view} onOpenCapture={onOpenCapture} />,
  );
  expect(html).toContain('暂无视频或图片素材');
  click('导入素材');
  expect(props.send).toHaveBeenCalledExactlyOnceWith({ type: 'import_asset' });
  click('拍演示');
  expect(onOpenCapture).toHaveBeenCalledOnce();
});

it.each(['image', 'video'] as const)('登记的 %s 显示真实时长，音频不混入视觉素材抽屉', (kind) => {
  const props = resourceProps();
  const asset = {
    id: 'original',
    kind,
    sha256: 'a'.repeat(64),
    location: { kind: 'archived', path: 'assets/media' },
    licenseStatus: 'owned',
    durationTicks: 120000,
  } as const;
  const audio = {
    id: 'bgm',
    kind: 'audio',
    sha256: 'b'.repeat(64),
    location: { kind: 'archived', path: 'assets/bgm.wav' },
    licenseStatus: 'owned',
    durationTicks: 120000,
  } as const;
  const view = { ...props.view, work: { ...props.view.work, assets: [asset, audio] } };
  const { html } = renderActions(<AssetsTab {...props} view={view} />);
  expect(html).toContain('>0:02<');
  expect(html).not.toContain('bgm.wav');
  expect(html).not.toMatch(/插入时间轴|Vlog 快剪|在线素材与生成/);
});

it('录屏素材优先显示关联片段可读标题，而非随机哈希文件名', () => {
  const props = resourceProps();
  const captureAsset = {
    id: 'cap-1',
    kind: 'video',
    sha256: 'c'.repeat(64),
    location: { kind: 'archived', path: 'assets/captures/cap-7d3e9c2ecd5d4.mp4' },
    licenseStatus: 'owned',
    durationTicks: 150000,
  } as const;
  const mainTrack = props.view.work.tracks[0];
  const baseClip = mainTrack?.clips[0];
  if (!mainTrack || !baseClip) throw Error('缺少主轨片段');
  const captureClip = {
    ...baseClip,
    id: 'cap-clip',
    title: 'Claude Agent',
    takes: [
      {
        id: 't1',
        label: 'A',
        payload: { kind: 'media', assetId: 'cap-1', stream: 'visual' },
      },
    ],
    activeTakeId: 't1',
  } as const;
  const view = {
    ...props.view,
    work: {
      ...props.view.work,
      assets: [captureAsset],
      tracks: [{ ...mainTrack, clips: [captureClip] }, ...props.view.work.tracks.slice(1)],
    },
  };
  const { html } = renderActions(<AssetsTab {...props} view={view} />);
  expect(html).toContain('录屏');
  expect(html).toContain('>Claude Agent</strong>');
  expect(html).not.toContain('>cap-7d3e9c2ecd5d4.mp4</strong>');
});

it('Windows 上素材面板禁用拍演示入口并标注仅 macOS 可用', () => {
  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    platform: 'Win32',
  });
  try {
    const props = resourceProps();
    const { html } = renderActions(<AssetsTab {...props} onOpenCapture={vi.fn()} />);
    expect(html).toContain('拍演示（仅 macOS）');
    expect(html).toMatch(/<button(?=[^>]*\bdisabled="")[^>]*title="单窗口录屏目前仅 macOS 可用"/);
    expect(html).toContain('单窗口录屏目前仅 macOS 可用');
  } finally {
    vi.unstubAllGlobals();
  }
});
