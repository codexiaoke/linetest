import { expect, it, vi } from 'vitest';
import { AssetsTab } from '../AssetsTab';
import { renderActions, resourceProps } from './resource-fixture';

it('空素材库可从播放头导入并触发拍演示', () => {
  const props = resourceProps();
  const onOpenCapture = vi.fn();
  const view = { ...props.view, work: { ...props.view.work, tracks: [] } };
  const { html, click } = renderActions(
    <AssetsTab {...props} view={view} onOpenCapture={onOpenCapture} />,
  );
  expect(html).toContain('暂无视频或图片素材');
  click('导入素材');
  expect(props.send).toHaveBeenCalledWith({ type: 'import_asset', insertAtTick: props.tick });
  click('拍演示');
  expect(onOpenCapture).toHaveBeenCalledOnce();
});

it.each([
  ['image', 'overlay'],
  ['video', 'main'],
] as const)('登记的 %s 素材按真实时长插入 %s 轨，音频不混入视觉素材抽屉', (kind, trackId) => {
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
  const { html, click } = renderActions(<AssetsTab {...props} view={view} />);
  expect(html).toContain('00:02.000');
  expect(html).not.toContain('bgm.wav');
  click('插入时间轴');
  expect(props.send).toHaveBeenCalledWith({
    type: 'command',
    command: expect.objectContaining({
      type: 'add_clip',
      trackId,
      clip: expect.objectContaining({
        range: { startTick: 90000, endTick: 210000 },
        takes: [
          expect.objectContaining({
            payload: {
              kind: 'media',
              assetId: 'original',
              stream: 'visual',
            },
          }),
        ],
      }),
    }),
  });
});
