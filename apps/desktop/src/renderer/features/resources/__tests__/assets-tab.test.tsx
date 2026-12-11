import { expect, it, vi } from 'vitest';
import { PluginStatusSummarySchema } from '@linetest/contracts';
import { AssetsTab } from '../AssetsTab';
import { renderActions, resourceProps } from './resource-fixture';

vi.mock('react/jsx-dev-runtime', { spy: true });

it('素材插件表单按宿主状态展示并派发查询与生成请求', async () => {
  const props = resourceProps();
  const common = { description: '', enabled: true, configured: true };
  const plugins = PluginStatusSummarySchema.array().parse([
    { ...common, id: 'pexels_stock_media', name: 'Pexels 图库', kind: 'media_source' },
    { ...common, id: 'openai_image_gen', name: 'OpenAI 图像生成', kind: 'generative_media' },
    {
      ...common,
      id: 'another_search',
      name: '未配置图库',
      kind: 'media_source',
      configured: false,
    },
  ]);
  const { html, submit } = renderActions(<AssetsTab {...props} plugins={plugins} />);
  expect(html).toContain('在线素材与生成');
  expect(html).toContain('未配置图库');
  expect(html).toContain('待配置');
  expect(html).not.toContain('<form aria-label="未配置图库"');
  const fields = new FormData();
  fields.set('input', '  蓝色星云  ');
  await submit('Pexels 图库', fields);
  expect(props.send).toHaveBeenLastCalledWith({
    type: 'invoke_plugin_media_search',
    pluginId: 'pexels_stock_media',
    query: '蓝色星云',
  });
  await submit('OpenAI 图像生成', fields);
  expect(props.send).toHaveBeenLastCalledWith({
    type: 'invoke_plugin_generate_media',
    pluginId: 'openai_image_gen',
    prompt: '蓝色星云',
  });
  expect(renderActions(<AssetsTab {...props} />).html).toContain('设置 → 扩展插件');
});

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
  ['image', 'overlay', 90000],
  ['video', 'main', 240000],
] as const)(
  '登记的 %s 素材按真实时长防重叠插入 %s 轨，音频不混入视觉素材抽屉',
  (kind, trackId, expectedStart) => {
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
          range: { startTick: expectedStart, endTick: expectedStart + 120000 },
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
  },
);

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
