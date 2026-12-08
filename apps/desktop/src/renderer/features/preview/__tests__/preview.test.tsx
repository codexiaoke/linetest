import * as media from '../useMediaFrames';
import { expect, it, vi, afterEach } from 'vitest';
import * as preparation from '../usePreparedScenes';
import { renderToStaticMarkup } from 'react-dom/server';
import { CandidateCompareView } from '../CandidateCompareView';
import {
  CaptureBridge,
  CaptureBridgeContext,
  SceneBridge,
  SceneBridgeContext,
} from '../../../shared/state';
import { captureFixture, fixture } from '../../../shared/testing';
import { DesktopRequestSchema } from '@linetest/contracts';
import { evalFrame, prepareWorkScenes, renderFrameToHtml } from '@linetest/scene-runtime';
import { currentTransform, frameImage, normalizedPoint, regionBetween } from '../scene-document';
import { viewport, setTransform } from '../../../shared/model';
import { PreviewMonitor } from '../PreviewMonitor';
import * as ui from '../../../shared/ui';

afterEach(() => vi.restoreAllMocks());

it('从竖屏监看派发模糊填边重排，并用提醒定位到对应片段', () => {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error('缺少作品');
  const timing = view.timeline.clips[0];
  if (!timing) throw Error('缺少片段');
  const send = vi.fn().mockResolvedValue(true);
  const pick = vi.fn();
  const setFrame = vi.fn();
  const buttons = vi.spyOn(ui, 'Button');
  const selects = vi.spyOn(ui, 'Select');
  const props = {
    view: { ...view, work: { ...view.work, aspectRatio: '9:16' as const } },
    clip: undefined,
    frame: 2,
    frameCount: 96,
    setFrame,
    send,
    report: vi.fn(),
    pick,
    attach: vi.fn(),
    prompter: false,
    closePrompter: vi.fn(),
  };
  const html = renderToStaticMarkup(
    <PreviewMonitor
      {...props}
      portraitWarnings={[
        { clipId: timing.clipId, reason: 'small_text', message: '字号小于竖屏阅读建议' },
      ]}
    />,
  );
  expect(html).toContain('竖屏复核提醒');
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain('title="small_text"');
  expect(html).toContain('字号小于竖屏阅读建议');
  expect(selects.mock.calls[0]?.[0].options.map((option) => option.value)).toEqual([
    'blur_background',
    'contain',
    'cover',
  ]);
  for (const label of ['竖屏自动重排', timing.clipId]) {
    const button = buttons.mock.calls.find(([button]) => button.children === label)?.[0];
    if (!button?.onClick || button.disabled) throw Error('按钮不可用：' + label);
    Reflect.apply(button.onClick, undefined, []);
  }
  expect(DesktopRequestSchema.parse(send.mock.lastCall?.[0])).toEqual({
    type: 'auto_reflow_portrait',
    defaultFit: 'blur_background',
  });
  expect(pick).toHaveBeenCalledWith(timing.clipId);
  expect(setFrame).toHaveBeenCalledWith(timing.startFrame);
  expect(renderToStaticMarkup(<PreviewMonitor {...props} view={view} />)).not.toContain(
    '竖屏自动重排',
  );
});

it('竖屏变换只覆盖当前画幅', () => {
  const view = fixture('base').view;
  if (view.status === 'empty') throw Error();
  const original = view.work.tracks[0]?.clips[0];
  if (!original) throw Error();
  const clip = { ...original, aspectOverrides: { '9:16': { x: 0.3 } } };
  expect(currentTransform(clip, '16:9').x).toBe(0);
  const transform = currentTransform(clip, '9:16');
  expect(transform.x).toBe(0.3);
  expect(DesktopRequestSchema.parse(setTransform(clip.id, '9:16', transform))).toMatchObject({
    command: { clipId: clip.id, aspectRatio: '9:16', transform },
  });
});
it('反向框选夹紧边界并忽略空选区', () => {
  const point = normalizedPoint(80, 200, { left: 10, top: 20, width: 100, height: 100 });
  expect(regionBetween(point, { x: 0.2, y: 0 })).toMatchObject({ x: 0.2, y: 0, height: 1 });
  expect(regionBetween(point, point)).toBeUndefined();
});
it('工作台切换主题时，成片文档逐字节一致', async () => {
  const docs: string[] = [];
  for (const theme of ['dark', 'light'] as const) {
    const snapshot = fixture('base', theme),
      view = snapshot.view;
    if (view.status === 'empty') throw Error();
    const scene = await prepareWorkScenes(view.work, view.timeline);
    vi.spyOn(preparation, 'usePreparedScenes').mockReturnValue({
      scene,
      work: view.work,
      timeline: view.timeline,
    });
    const markup = renderToStaticMarkup(
      <main data-theme={theme}>
        <PreviewMonitor
          view={view}
          clip={undefined}
          frame={1}
          frameCount={96}
          setFrame={() => {}}
          send={async () => true}
          report={(e) => {
            throw e;
          }}
          pick={() => {}}
          attach={() => {}}
          prompter={false}
          closePrompter={() => {}}
        />
      </main>,
    );
    const document = markup.match(/<iframe[^>]*srcDoc="([^"]*)"/i)?.[1];
    expect(document).toBeDefined();
    expect(markup).toContain('sandbox=""');
    const transport = markup.match(
      /<footer[^>]*aria-label="预览走带条"[^>]*>([\s\S]*?)<\/footer>/,
    )?.[1];
    for (const text of [
      '>F1</small>',
      '1920×1080',
      '跳至片头',
      '上一帧',
      '播放',
      'aria-label="静音"',
      '下一帧',
      '跳至片尾',
      '框选提问',
      '排版检查',
    ])
      expect(transport).toContain(text);
    expect(markup).not.toContain('<header');
    expect(markup).not.toContain('Tick ');
    expect(markup).not.toContain('排版检查明细');
    expect(markup).not.toContain('A/B 对比');
    const svg = renderFrameToHtml(evalFrame(scene, 1, viewport(view.work.aspectRatio)));
    expect(await frameImage(svg, viewport(view.work.aspectRatio))).toBeUndefined();
    if (!document) throw Error('未生成成片文档');
    docs.push(document);
  }
  expect(docs[0]).toBe(docs[1]);
  expect(docs[0]).toContain('data-clip-id=&quot;intro&quot;');
  expect(docs[0]).not.toMatch(/--ui-|theme-tokens|data-theme/);
});

it('监看画布把已解码的图片传给成片 SVG，保持沙箱隔离', async () => {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error('缺少作品');
  const base = view.work.tracks[0]?.clips[0];
  if (!base) throw Error('缺少片段');
  const asset = {
    id: 'poster',
    kind: 'image',
    sha256: 'a'.repeat(64),
    location: { kind: 'archived', path: 'assets/poster.png' },
    licenseStatus: 'owned',
  } as const;
  const clip = {
    ...base,
    takes: [
      {
        id: base.activeTakeId,
        label: '画面',
        payload: { kind: 'media', assetId: asset.id, stream: 'visual' },
      },
    ],
  } as const;
  const work = {
    ...view.work,
    assets: [asset],
    tracks: [{ id: 'main', kind: 'main', title: '主画', clips: [clip] }],
  } as const;
  const scene = await prepareWorkScenes(work, view.timeline);
  vi.spyOn(preparation, 'usePreparedScenes').mockReturnValue({
    work,
    timeline: view.timeline,
    scene,
  });
  const image = 'data:image/png;base64,AQID';
  vi.spyOn(media, 'useMediaFrames').mockReturnValue({
    pending: false,
    frames: { poster: { 0: image } },
    sizes: { poster: { widthPx: 320, heightPx: 240 } },
  });
  const draw = () =>
    renderToStaticMarkup(
      <PreviewMonitor
        view={{ ...view, work }}
        clip={undefined}
        frame={1}
        frameCount={96}
        setFrame={vi.fn()}
        send={vi.fn()}
        report={vi.fn()}
        pick={vi.fn()}
        attach={vi.fn()}
        prompter={false}
        closePrompter={vi.fn()}
      />,
    );
  const html = draw();
  expect(html).toContain('href=&quot;' + image + '&quot;');
  expect(html).toContain('sandbox=""');

  vi.mocked(media.useMediaFrames).mockReturnValue({ pending: true, frames: {}, sizes: {} });
  // 首帧图片未解码时提前导航占位文档，会让真实 Electron 的无脚本子帧在首次导入时空白。
  const waiting = draw();
  expect(waiting).toContain('data-scene-canvas=""');
  expect(waiting).not.toContain('素材帧待解码');
  expect(waiting).not.toContain(image);
});

it('录制旁车驱动普通预览和候选画布，两者的光标路径和波纹均与同帧运行时结果一致', async () => {
  const { asset, clip, events, view } = captureFixture();
  const bridge = new CaptureBridge({ readCaptureEvents: async () => events }, vi.fn());
  await bridge.readCaptureEvents(asset);
  const scene = await prepareWorkScenes(view.work, view.timeline);
  vi.spyOn(preparation, 'usePreparedScenes').mockReturnValue({
    scene,
    work: view.work,
    timeline: view.timeline,
  });
  const frame = 3,
    size = { widthPx: 640, heightPx: 480 };
  vi.spyOn(media, 'useMediaFrames').mockReturnValue({
    pending: false,
    frames: {},
    sizes: { [asset.id]: size },
  });
  const expected = renderFrameToHtml(
    evalFrame(
      {
        ...scene,
        mediaSources: { [asset.id]: { ...size, durationTicks: asset.durationTicks ?? 0 } },
      },
      frame,
      viewport(view.work.aspectRatio),
      { [asset.id]: events.clicks },
    ),
  );
  const shapes = expected.match(
    /<circle [^>]+\/><path transform="translate\([^"]+" d="M0 0 L0.19 1 [^>]+\/>/,
  );
  if (!shapes) throw Error('运行时帧缺少点击波纹与矢量光标');
  const encoded = shapes[0]
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
  const props = { view, frame, send: vi.fn(), report: vi.fn() };
  for (const canvas of [
    <PreviewMonitor
      {...props}
      clip={clip}
      frameCount={96}
      setFrame={vi.fn()}
      pick={vi.fn()}
      attach={vi.fn()}
      prompter={false}
      closePrompter={vi.fn()}
    />,
    <CandidateCompareView
      {...props}
      clip={clip}
      takeId={clip.activeTakeId}
      slot="B"
      change={vi.fn()}
      playing={false}
      inspect={false}
      onIssueCount={vi.fn()}
    />,
  ]) {
    const html = renderToStaticMarkup(
      <CaptureBridgeContext.Provider value={bridge}>{canvas}</CaptureBridgeContext.Provider>,
    );
    expect(html).toContain(encoded);
  }
});

it('自定义画面未加载完时不提前渲染占位帧；加载完成后同步命中缓存直接出图', async () => {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error('缺少作品');
  const base = view.work.tracks[0]?.clips[0];
  if (!base) throw Error('缺少片段');
  const clip = {
    ...base,
    takes: [
      {
        id: base.activeTakeId,
        label: '自定义片头',
        payload: { kind: 'custom_scene' as const, path: 'scenes/hero.ts', props: {} },
      },
    ],
  };
  const work = {
    ...view.work,
    tracks: [{ id: 'main', kind: 'main' as const, title: '主画', clips: [clip] }],
  };
  const scene = await prepareWorkScenes(work, view.timeline);
  vi.spyOn(preparation, 'usePreparedScenes').mockReturnValue({
    work,
    timeline: view.timeline,
    scene,
  });

  const code = 'export function renderFrame() { return "<text>CUSTOM_HERO_OK</text>"; }';
  const sceneBridge = new SceneBridge({ readCustomScene: async () => code });

  // 加载前：自定义画面处于 pending，不应把“正在准备画面”或未加载占位 SVG 塞入新 iframe key。
  const pendingHtml = renderToStaticMarkup(
    <SceneBridgeContext.Provider value={sceneBridge}>
      <PreviewMonitor
        view={{ ...view, work }}
        clip={clip}
        frame={0}
        frameCount={96}
        setFrame={() => {}}
        send={async () => true}
        report={(e) => {
          throw e;
        }}
        pick={() => {}}
        attach={() => {}}
        prompter={false}
        closePrompter={() => {}}
      />
    </SceneBridgeContext.Provider>,
  );
  expect(pendingHtml).not.toContain('CUSTOM_HERO_OK');

  // 预热缓存后：peekCustomScene 同步命中，首屏渲染即包含真实自定义画面 SVG。
  await sceneBridge.readCustomScene('scenes/hero.ts');
  expect(sceneBridge.peekCustomScene('scenes/hero.ts')).toBe(code);
  const readyHtml = renderToStaticMarkup(
    <SceneBridgeContext.Provider value={sceneBridge}>
      <PreviewMonitor
        view={{ ...view, work }}
        clip={clip}
        frame={0}
        frameCount={96}
        setFrame={() => {}}
        send={async () => true}
        report={(e) => {
          throw e;
        }}
        pick={() => {}}
        attach={() => {}}
        prompter={false}
        closePrompter={() => {}}
      />
    </SceneBridgeContext.Provider>,
  );
  expect(readyHtml).toContain('CUSTOM_HERO_OK');
});
