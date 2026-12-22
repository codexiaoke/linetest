import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import * as runtime from '@linetest/scene-runtime';
import type { WorkView } from '../../../shared/model';
import {
  AssetCache,
  AssetReaderContext,
  SceneBridge,
  SceneBridgeContext,
} from '../../../shared/state';
import { createMiniNode } from '../../../shared/testing/mini-node';
import { fixture } from '../../../shared/testing';
import { prepareProjection } from '../hooks/usePreparedScenes';
import * as audio from '../audio/audio-playback-runner';
import { PreviewMonitor, type PreviewMonitorHandle } from '../PreviewMonitor';
import * as media from '../useMediaFrames';
import { installReactDomShim, restoreReactDomShim, type MiniNode } from './mini-dom-test-helpers';

afterEach(restoreReactDomShim);

function viewWithTitle(title: string) {
  const { view } = fixture('base');
  if (view.status !== 'base') throw Error('缺少作品');
  const track = view.work.tracks[0];
  const clip = track?.clips[0];
  const take = clip?.takes[0];
  const payload = take?.payload;
  const card = payload?.kind === 'primitive_scene' && payload.objects[0];
  if (!clip || !track || !take || !card || card.kind !== 'callout_card') throw Error('缺少说明卡');
  const takes = [{ ...take, payload: { ...payload, objects: [{ ...card, title }] } }];
  const tracks = [{ ...track, clips: [{ ...clip, takes }] }];
  return { ...view, work: { ...view.work, tracks } };
}

function delayPreparation() {
  let resolve: (value: runtime.PreparedWorkScenes) => void = () => {};
  const promise = new Promise<runtime.PreparedWorkScenes>((done) => {
    resolve = done;
  });
  vi.spyOn(runtime, 'prepareWorkScenes').mockReturnValueOnce(promise);
  return resolve;
}

function setupDom() {
  const { container, iframes } = installReactDomShim();
  const create = document.createElement.bind(document);
  const canvases: MiniNode[] = [];
  const draw = vi.fn();
  const makeCanvas = () => {
    const node = createMiniNode('canvas', 1, null);
    canvases.push(node);
    return Object.assign(node, { getContext: () => ({ drawImage: draw }) });
  };
  Object.assign(document, {
    createElement: (tag: string) =>
      tag === 'canvas'
        ? makeCanvas()
        : Object.assign(create(tag), { clientWidth: 800, clientHeight: 450 }),
    createElementNS: (_: string, tag: string) => document.createElement(tag),
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('requestAnimationFrame', window.requestAnimationFrame);
  vi.stubGlobal('cancelAnimationFrame', window.cancelAnimationFrame);
  return { root: createRoot(container), iframes, canvases, draw };
}

function mountPreview() {
  const { root, iframes, canvases, draw } = setupDom();
  const cache = new AssetCache(vi.fn());
  const ref = createRef<PreviewMonitorHandle>();
  const props = {
    clip: undefined,
    frame: 0,
    frameCount: 96,
    setFrame: vi.fn(),
    send: vi.fn(),
    report: vi.fn(),
    pick: vi.fn(),
    attach: vi.fn(),
    prompter: false,
    closePrompter: vi.fn(),
  };
  const decode = vi
    .spyOn(media, 'useMediaFrames')
    .mockReturnValue({ pending: false, frames: {}, sizes: {} });
  const render = async (view: WorkView, wait = true, bridge?: SceneBridge) => {
    if (wait) await prepareProjection(view.work, view.timeline);
    await act(async () =>
      root.render(
        <SceneBridgeContext.Provider value={bridge}>
          <AssetReaderContext.Provider value={cache}>
            <PreviewMonitor {...props} ref={ref} view={{ ...view }} />
          </AssetReaderContext.Provider>
        </SceneBridgeContext.Provider>,
      ),
    );
  };
  const front = () => iframes().find((node) => node.attributes.has('data-scene-canvas'));
  const back = () => iframes().find((node) => !node.attributes.has('data-scene-canvas'));
  const hit = () =>
    front()?.parentNode?.childNodes.some((node) =>
      node.childNodes.some((child) => child.attributes.has('data-element')),
    );
  const paint = async () => {
    await act(async () => back()?.load?.());
    await act(async () => vi.mocked(window.requestAnimationFrame).mock.calls.at(-1)?.[0](1));
  };
  async function open(view: WorkView) {
    await render(view);
    if (back()) await paint();
  }
  return {
    render,
    open,
    decode,
    ref,
    canvases,
    draw,
    front,
    back,
    hit,
    paint,
    iframes,
    report: props.report,
    close: () => act(async () => root.unmount()),
  };
}

function doc(node: MiniNode | undefined) {
  return node?.attributes.get('srcDoc') ?? node?.attributes.get('srcdoc');
}

it('追加片尾改变整片缓存键，已显示的相同首帧不重新导航', async () => {
  const stage = mountPreview();
  const view = viewWithTitle('片头');
  const main = view.work.tracks[0];
  const clip = main?.clips[0];
  const timing = view.timeline.clips[0];
  if (!main || !clip || !timing) throw Error('缺少片头');
  const range = { startTick: 240000, endTick: 480000 };
  const clips = [clip, { ...clip, id: 'tail', range }];
  const next = {
    ...view,
    work: { ...view.work, tracks: [{ ...main, clips }] },
    timeline: {
      ...view.timeline,
      clips: [timing, { ...timing, clipId: 'tail', range, startFrame: 96, endFrame: 192 }],
    },
  };
  try {
    await stage.open(view);
    const first = stage.front();
    expect(doc(first)).toContain('片头');
    await stage.render(next);
    expect(stage.front()).toBe(first);
    expect(stage.hit()).toBe(true);
  } finally {
    await stage.close();
  }
});

it('同作品先保留前台像素，准备、取帧、导航和绘制期间均不可点击引用', async () => {
  const stage = mountPreview();
  const next = viewWithTitle('新画面');
  const scene = await runtime.prepareWorkScenes(next.work, next.timeline);
  try {
    await stage.open(viewWithTitle('旧画面'));
    const first = stage.front();
    expect(stage.hit()).toBe(true);
    const resolve = delayPreparation();
    await stage.render(next, false);
    expect(stage.front()).toBe(first);
    expect(stage.hit()).toBe(false);
    stage.decode.mockReturnValue({ pending: true, frames: {}, sizes: {} });
    await act(async () => resolve(scene));
    expect(stage.front()).toBe(first);
    expect(stage.hit()).toBe(false);
    stage.decode.mockReturnValue({ pending: false, frames: {}, sizes: {} });
    await stage.render(next);
    expect(doc(stage.back())).toContain('新画面');
    expect(stage.front()).toBe(first);
    await act(async () => stage.back()?.load?.());
    expect(stage.front()).toBe(first);
    expect(stage.hit()).toBe(false);
    await act(async () => vi.mocked(window.requestAnimationFrame).mock.calls.at(-1)?.[0](1));
    expect(doc(stage.front())).toContain('新画面');
    expect(stage.hit()).toBe(true);
    expect(first?.parentNode).toBeNull();
  } finally {
    await stage.close();
  }
});

it('换目录、切入试看、换方案或退出试看时同步清除原前台，空作品和关闭不留子文档', async () => {
  const stage = mountPreview();
  const a = viewWithTitle('原作品');
  const b = { ...viewWithTitle('新作品'), workDirectory: '/synthetic/other' };
  const card = { ...b, status: 'preview' as const, cardId: 'one' };
  const plan = { ...b, status: 'preview' as const, planId: 'one' };
  try {
    await stage.open(a);
    for (const view of [b, card, plan, b]) {
      const previous = stage.front();
      const next = { ...view, work: { ...view.work } };
      const scene = await runtime.prepareWorkScenes(next.work, next.timeline);
      const resolve = delayPreparation();
      await stage.render(next, false);
      expect(stage.iframes().some((node) => node === previous)).toBe(false);
      expect(doc(stage.front()) ?? '').not.toContain('新作品');
      await act(async () => resolve(scene));
      if (stage.back()) await stage.paint();
      expect(doc(stage.front())).toContain('新作品');
    }
    await stage.render({
      ...b,
      work: { ...b.work, tracks: [] },
      timeline: { clips: [], unresolved: [] },
    });
    expect(stage.iframes()).toHaveLength(0);
  } finally {
    await stage.close();
  }
  expect(stage.iframes()).toHaveLength(0);
});

it('准备失败报告错误并移除旧画面，重试可恢复', async () => {
  const stage = mountPreview();
  try {
    await stage.open(viewWithTitle('旧画面'));
    const error = Error('准备失败');
    vi.spyOn(runtime, 'prepareWorkScenes').mockRejectedValueOnce(error);
    await stage.render(viewWithTitle('失败'), false);
    expect(stage.report).toHaveBeenCalledWith(error);
    expect(stage.iframes().some((node) => doc(node)?.includes('旧画面'))).toBe(false);
    await stage.open(viewWithTitle('已恢复'));
    expect(doc(stage.front())).toContain('已恢复');
  } finally {
    await stage.close();
  }
});

it('连续更新时撤销在途导航，迟到的绘制回调不能把中间版本翻到前台', async () => {
  const stage = mountPreview();
  try {
    await stage.open(viewWithTitle('初始'));
    const first = stage.front();
    await stage.render(viewWithTitle('过期'));
    const obsolete = stage.back();
    expect(doc(obsolete)).toContain('过期');
    await act(async () => obsolete?.load?.());
    const stalePaint = vi.mocked(window.requestAnimationFrame).mock.calls.at(-1)?.[0];
    await stage.render(viewWithTitle('最终'));
    expect(obsolete?.parentNode).toBeNull();
    await act(async () => stalePaint?.(1));
    expect(stage.front()).toBe(first);
    expect(doc(stage.back())).toContain('最终');
    await stage.paint();
    expect(doc(stage.front())).toContain('最终');
    expect(stage.iframes()).toHaveLength(1);
  } finally {
    await stage.close();
  }
});

it('接受试看后只将正式路径交给新源码桥，过期的准备结果不得重新请求暂存源码', async () => {
  const stage = mountPreview();
  const view = viewWithTitle('正式内容');
  const track = view.work.tracks[0];
  const clip = track?.clips[0];
  if (!track || !clip) throw Error('缺少镜头');
  const custom = (path: string) => {
    const payload = { kind: 'custom_scene' as const, runtime: 'html' as const, path, props: {} };
    const takes = [{ id: clip.activeTakeId, label: '画面', payload }];
    const tracks = [{ ...track, clips: [{ ...clip, takes }] }];
    return { ...view, work: { ...view.work, tracks } };
  };
  const preview = {
    ...custom('scenes/.staging/card.ts'),
    status: 'preview' as const,
    cardId: 'one',
  };
  const official = custom('scenes/card.ts');
  const source = (text: string) =>
    'export function renderFrame(){return {html:"<p>' + text + '</p>"}}';
  const staging = new SceneBridge({ readCustomScene: async () => source('试看画面') });
  const read = vi.fn(async () => source('正式画面'));
  const accepted = new SceneBridge({ readCustomScene: read });
  try {
    await stage.render(preview, true, staging);
    await stage.paint();
    expect(doc(stage.front())).toContain('试看画面');
    const late = delayPreparation();
    await stage.render({ ...preview, timeline: { ...preview.timeline } }, false, staging);
    const ready = delayPreparation();
    await stage.render(official, false, accepted);
    expect(doc(stage.front()) ?? '').not.toContain('试看画面');
    const oldScene = await runtime.prepareWorkScenes(preview.work, preview.timeline);
    await act(async () => late(oldScene));
    expect(read).not.toHaveBeenCalled();
    const scene = await runtime.prepareWorkScenes(official.work, official.timeline);
    await act(async () => ready(scene));
    await stage.paint();
    expect(read).toHaveBeenCalledExactlyOnceWith('scenes/card.ts');
    expect(doc(stage.front())).toContain('正式画面');
  } finally {
    await stage.close();
  }
});

it('顺播更新时保留已绘制的画布，合成文档就绪后释放，音频沿原时钟先停后启', async () => {
  const stage = mountPreview();
  const sessions: string[] = [];
  const audioStart = vi.spyOn(audio, 'startAudioPlaybackSession').mockImplementation(() => {
    sessions.push('start');
    return () => {
      sessions.push('stop');
    };
  });
  const pixels = document.createElement('canvas');
  pixels.width = 640;
  pixels.height = 360;
  const next = viewWithTitle('新合成');
  const scene = await runtime.prepareWorkScenes(next.work, next.timeline);
  try {
    const view = viewWithTitle('片头');
    await stage.open(view);
    stage.decode.mockReturnValue({ pending: false, frames: {}, sizes: {}, canvas: pixels });
    await act(async () => stage.ref.current?.playFrom(12));
    expect(stage.draw).toHaveBeenCalledWith(pixels, 0, 0);
    const screen = stage.canvases.at(-1);
    expect(screen?.attributes.has('data-scene-canvas')).toBe(true);
    const resolve = delayPreparation();
    await stage.render(next, false);
    expect(sessions).toEqual(['start', 'stop']);
    expect(screen?.parentNode).toBeTruthy();
    stage.decode.mockReturnValue({ pending: false, frames: {}, sizes: {} });
    await act(async () => resolve(scene));
    expect(sessions).toEqual(['start', 'stop', 'start']);
    expect(audioStart.mock.calls[1]?.[0].origin).toBe(audioStart.mock.calls[0]?.[0].origin);
    expect(screen?.parentNode).toBeTruthy();
    expect(doc(stage.back())).toContain('新合成');
    await act(async () => stage.back()?.load?.());
    expect(screen?.parentNode).toBeNull();
    expect(doc(stage.front())).toContain('新合成');
  } finally {
    await stage.close();
  }
  expect(sessions).toEqual(['start', 'stop', 'start', 'stop']);
});
