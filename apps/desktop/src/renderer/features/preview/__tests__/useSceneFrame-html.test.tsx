import * as fonts from '../../../shared/media/film-fonts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import {
  TRANSPARENT_MEDIA_PLACEHOLDER,
  type PreparedWorkScenes,
  type ProjectedWork,
} from '@linetest/scene-runtime';
import { SceneBridge, SceneBridgeContext } from '../../../shared/state';
import { composeRenderedFrame, evaluateInitialFrame } from '../hooks/scene-frame-eval';
import { SceneViewport } from '../SceneViewport';
import { useSceneFrame } from '../useSceneFrame';
import {
  createPreviewWork,
  installReactDomShim,
  restoreReactDomShim,
} from './mini-dom-test-helpers';

function Harness(props: {
  work: ProjectedWork;
  scene: PreparedWorkScenes;
  frame: number;
  playing?: boolean;
  onState: (state: ReturnType<typeof useSceneFrame>) => void;
}) {
  const state = useSceneFrame({
    work: props.work,
    scene: props.scene,
    playhead: props.frame,
    playing: props.playing ?? false,
    viewport: { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 },
    report: vi.fn(),
  });
  props.onState(state);
  return <div>{state.svg}</div>;
}

async function htmlPlayback(source: string) {
  const path = 'scenes/paper.ts';
  const preparation = await createPreviewWork('paper', path);
  const readHtmlLayout = vi.fn(async () => ({
    nodes: [
      {
        id: 'list',
        x: 0,
        y: 0,
        width: 800,
        height: 240,
        clips: [],
        scaleY: 1,
        clientTop: 0,
        clientHeight: 240,
        scrollHeight: 800,
        singleChild: true,
        ancestors: [],
      },
      {
        id: 'note',
        x: 80,
        y: 60,
        width: 200,
        height: 120,
        clips: [],
        scaleY: 1,
        clientTop: 0,
        clientHeight: 120,
        scrollHeight: 120,
        singleChild: false,
        ancestors: ['list'],
      },
    ],
    overflow: [],
  }));
  const bridge = new SceneBridge({ readCustomScene: async () => source, readHtmlLayout });
  await bridge.readCustomScene(path);
  const { container, iframes } = installReactDomShim();
  const root = createRoot(container);
  return { preparation, bridge, readHtmlLayout, iframes, root };
}

const paper = `export function renderFrame({timeSec,localFrame,motion}) {
  return {html:'<div>纸卡 '+localFrame+'</div>',camera:motion.cameraSequence(timeSec,[{at:0},{at:1,zoom:2}])}
}`;

afterEach(() => restoreReactDomShim());

it('坐标镜头连续播放 30 帧直接跟随播放头，无过期采样和测量', async () => {
  const { preparation, bridge, readHtmlLayout, root } = await htmlPlayback(paper);
  const frames: (number | undefined)[] = [];
  try {
    for (let frame = 0; frame < 30; frame++) {
      frames.length = 0;
      await act(async () =>
        root.render(
          <SceneBridgeContext.Provider value={bridge}>
            <Harness
              {...preparation}
              playing
              frame={frame}
              onState={(s) => frames.push(s.evaluated?.frameIndex)}
            />
          </SceneBridgeContext.Provider>,
        ),
      );
      expect(new Set(frames)).toEqual(new Set([frame]));
    }
    expect(readHtmlLayout).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it('目标镜头变焦与滚动共用几何，静止帧复用文档，布局改变重新测量', async () => {
  const { preparation, bridge, readHtmlLayout, root } = await htmlPlayback(`
    export function renderFrame({localFrame,timeSec,ui}) {
      ui.scrollTo('list','note',{at:0,duration:0.5,align:'start'});
      return {html:'<div data-lt-id="list"><div data-lt-id="note">'+(localFrame<30?'纸卡':'换页')+'</div></div>',
        camera:{target:'note',zoom:1+Math.min(0.5,timeSec)}}
    }`);
  const frames = new Map<number, string>();
  const render = (frame: number) =>
    act(async () =>
      root.render(
        <SceneBridgeContext.Provider value={bridge}>
          <Harness
            {...preparation}
            playing
            frame={frame}
            onState={(s) => {
              if (s.evaluated) frames.set(s.evaluated.frameIndex, s.svg);
            }}
          />
        </SceneBridgeContext.Provider>,
      ),
    );
  try {
    await render(0);
    await act(async () => vi.waitFor(() => expect(readHtmlLayout).toHaveBeenCalledTimes(1)));
    for (let frame = 1; frame < 30; frame++) {
      await render(frame);
      expect(frames.get(frame)).toContain('data-lt-camera');
    }
    expect(frames.get(0)).toContain('translate(780px,420px)');
    expect(frames.get(1)).not.toEqual(frames.get(0));
    expect(frames.get(29)).toContain('top:-60px!important');
    expect(frames.get(29)).toEqual(frames.get(20));
    expect(readHtmlLayout).toHaveBeenCalledTimes(1);
    await render(30);
    await act(async () => vi.waitFor(() => expect(readHtmlLayout).toHaveBeenCalledTimes(2)));
    expect(frames.get(30)).toContain('换页');
  } finally {
    await act(async () => root.unmount());
  }
});

it('1080p HTML 沙箱连续 30 帧就绪即切换，加载中保留前帧且只追最新一次请求', async () => {
  vi.useFakeTimers();
  const { preparation, bridge, iframes, root } = await htmlPlayback(paper);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const render = (frame: number, playing = true) =>
    act(async () =>
      root.render(
        <SceneBridgeContext.Provider value={bridge}>
          <SceneViewport
            work={preparation.work}
            preparation={preparation}
            frame={frame}
            playing={playing}
            interactive={false}
            inspect={false}
            clip={undefined}
            onIssueCount={vi.fn()}
            report={vi.fn()}
            boxing={false}
            pick={vi.fn()}
            attach={vi.fn()}
            pause={vi.fn()}
          />
        </SceneBridgeContext.Provider>,
      ),
    );
  const slot = (front: boolean) => {
    const matches = iframes().filter((i) => i.attributes.has('data-scene-canvas') === front);
    expect(matches).toHaveLength(1);
    const el = matches[0];
    if (!el) throw Error('缺少预览文档');
    expect(el.attributes.get('sandbox')).toBe('');
    expect(el.attributes.get('width')).toBe('1920');
    expect(el.attributes.get('height')).toBe('1080');
    return el;
  };
  const doc = (front: boolean) =>
    slot(front).attributes.get('srcDoc') ?? slot(front).attributes.get('srcdoc');
  try {
    await render(0);
    for (let frame = 1; frame <= 30; frame++) {
      const previous = slot(true);
      await render(frame);
      expect(slot(true)).toBe(previous);
      expect(doc(true)).toContain('纸卡 ' + (frame - 1) + '</div>');
      expect(doc(false)).toContain('纸卡 ' + frame + '</div>');
      await act(async () => slot(false).load?.());
      expect(doc(true)).toContain('纸卡 ' + frame + '</div>');
    }
    await render(31);
    await render(32);
    await render(33);
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(doc(true)).toContain('纸卡 30</div>');
    expect(doc(false)).toContain('纸卡 31</div>');
    await act(async () => slot(false).load?.());
    expect(doc(false)).toContain('纸卡 33</div>');
    await act(async () => slot(false).load?.());
    expect(doc(true)).toContain('纸卡 33</div>');
    expect(window.requestAnimationFrame).not.toHaveBeenCalled();
    await render(34, false);
    await act(async () => slot(false).load?.());
    expect(doc(true)).toContain('纸卡 33</div>');
    expect(window.requestAnimationFrame).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(220);
    });
    expect(doc(true)).toContain('纸卡 34</div>');
  } finally {
    await act(async () => root.unmount());
  }
});

it('首次切入内置字体保留上一帧，拖动时共享加载，仅交付就绪后的最新帧', async () => {
  const source = `export function renderFrame({localFrame}) {
    return {html:'<div style="font-family:'+(localFrame ? 'smiley-sans' : 'serif')+'">文字 '+localFrame+'</div>'}
  }`;
  const { preparation, bridge, root } = await htmlPlayback(source);
  let finish = () => {};
  const pending = new Promise<FontFace[]>((resolve) => {
    finish = () => resolve([]);
  });
  const load = vi.spyOn(fonts, 'loadFilmFaces').mockReturnValue(pending);
  let svg = '';
  const render = (frame: number) =>
    act(async () =>
      root.render(
        <SceneBridgeContext.Provider value={bridge}>
          <Harness
            {...preparation}
            frame={frame}
            onState={(state) => {
              svg = state.svg;
            }}
          />
        </SceneBridgeContext.Provider>,
      ),
    );
  try {
    await render(0);
    expect(svg).toContain('文字 0');
    expect(load).not.toHaveBeenCalled();
    await render(1);
    await render(2);
    expect(svg).toContain('文字 0');
    expect(load).toHaveBeenCalledOnce();
    await act(async () => finish());
    expect(svg).toContain('文字 2');
    await render(3);
    expect(svg).toContain('文字 3');
    expect(load).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
  }
});

it('主轨仅有 HTML 场景且通过 lt-asset:// 内嵌视频时，预览必须注入已解码视频帧而非空占位', async () => {
  const path = 'scenes/whiteboard.ts';
  const { scene } = await createPreviewWork('inline', path);
  const customScenes = {
    [path]: `export function renderFrame(ctx) {
      const src = ctx.asset('vid-inline', { inSec: 0, outSec: 6 });
      return { html: '<div class="card"><video src="' + src + '"></video></div>' };
    }`,
  };
  const viewport = { aspectRatio: '16:9' as const, widthPx: 1920, heightPx: 1080 };
  const initial = evaluateInitialFrame({
    prepared: scene,
    customScenesPending: false,
    frame: 3,
    viewport,
    clicks: {},
    customScenes,
  });
  expect(
    initial && 'evaluated' in initial && initial.evaluated.layers[0]?.inlineMedia,
  ).toHaveLength(1);
  const decodedFrame = 'data:image/png;base64,REVTQ1JFQVRFRF9GUkFNRQ==';
  const rendered = composeRenderedFrame({
    canvas: undefined,
    prepared: scene,
    initial,
    frame: 3,
    viewport,
    clicks: {},
    customScenes,
    layouts: undefined,
    mediaSizes: { 'vid-inline': { widthPx: 1920, heightPx: 1080 } },
    mediaFrames: { 'vid-inline': { 3: decodedFrame } },
    surfaceFrames: {},
  });
  expect(rendered && 'svg' in rendered ? rendered.svg : '').toContain(decodedFrame);
  expect(rendered && 'svg' in rendered ? rendered.svg : '').not.toContain(
    TRANSPARENT_MEDIA_PLACEHOLDER,
  );
});
