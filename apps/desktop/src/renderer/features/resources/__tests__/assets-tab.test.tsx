import { expect, it } from 'vitest';
import { AssetsTab } from '../AssetsTab';
import { renderActions, resourceProps } from './resource-fixture';

it('空素材库仍可从播放头导入', () => {
  const props = resourceProps();
  const view = { ...props.view, work: { ...props.view.work, tracks: [] } };
  const { html, click } = renderActions(<AssetsTab {...props} view={view} />);
  expect(html).toContain('暂无登记素材或片段出处');
  click('导入素材');
  expect(props.send).toHaveBeenCalledWith({ type: 'import_asset', insertAtTick: props.tick });
});

it.each([
  ['image', 'overlay'],
  ['video', 'main'],
  ['audio', 'audio'],
] as const)('登记的 %s 素材按真实时长插入 %s 轨', (kind, trackId) => {
  const props = resourceProps();
  const asset = {
    id: 'original',
    kind,
    sha256: 'a'.repeat(64),
    location: { kind: 'archived', path: 'assets/media' },
    licenseStatus: 'owned',
    durationTicks: 120000,
  } as const;
  const view = { ...props.view, work: { ...props.view.work, assets: [asset] } };
  const { html, click } = renderActions(<AssetsTab {...props} view={view} />);
  expect(html).toContain('00:02.000');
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
              stream: kind === 'audio' ? 'audio' : 'visual',
            },
          }),
        ],
      }),
    }),
  });
});
