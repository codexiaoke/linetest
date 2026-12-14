import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { TICKS_PER_SECOND } from '@linetest/contracts';
import {
  prepareWorkScenes,
  type PreparedWorkScenes,
  type ProjectedWork,
} from '@linetest/scene-runtime';
import { SceneBridge, SceneBridgeContext } from '../../../shared/state';
import { SceneViewport } from '../SceneViewport';
import * as media from '../useMediaFrames';
import { STALE_FRAME_HOLD_MS, useSceneFrame } from '../useSceneFrame';

const originalDocument = globalThis.document;
const originalWindow = globalThis.window;
const originalNode = globalThis.Node;

interface MiniNode {
  nodeType: number;
  nodeName: string;
  tagName: string;
  namespaceURI: string;
  ownerDocument: MiniDocument | null;
  parentNode: MiniNode | null;
  childNodes: MiniNode[];
  style: Record<string, string>;
  attributes: Map<string, string>;
  nodeValue: string;
  readonly firstChild: MiniNode | null;
  readonly nextSibling: MiniNode | null;
  textContent: string;
  appendChild: (child: MiniNode) => MiniNode;
  removeChild: (child: MiniNode) => MiniNode;
  insertBefore: (child: MiniNode, before: MiniNode | null) => MiniNode;
  setAttribute: (name: string, value: string) => void;
  removeAttribute: (name: string) => void;
  load?: () => void;
  addEventListener: (type: string, listen: (event: object) => void) => void;
  removeEventListener: () => void;
  contains: (other: MiniNode | null) => boolean;
}

interface MiniDocument {
  nodeType: number;
  nodeName: string;
  defaultView: object | null;
  documentElement: MiniNode | null;
  body: MiniNode | null;
  activeElement: MiniNode | null;
  createElement: (tag: string) => MiniNode;
  createTextNode: (text: string) => MiniNode;
  createComment: (text: string) => MiniNode;
  addEventListener: () => void;
  removeEventListener: () => void;
}

function createMiniNode(tag: string, nodeType: number, doc: MiniDocument | null): MiniNode {
  const node: MiniNode = {
    nodeType,
    nodeName: tag.toUpperCase(),
    tagName: tag.toUpperCase(),
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: doc,
    parentNode: null,
    childNodes: [],
    style: {},
    attributes: new Map(),
    nodeValue: '',
    get firstChild() {
      return node.childNodes[0] ?? null;
    },
    get nextSibling() {
      if (!node.parentNode) return null;
      const index = node.parentNode.childNodes.indexOf(node);
      return index >= 0 ? (node.parentNode.childNodes[index + 1] ?? null) : null;
    },
    get textContent() {
      return node.nodeType === 3
        ? node.nodeValue
        : node.childNodes.map((child) => child.textContent).join('');
    },
    set textContent(value: string) {
      if (node.nodeType === 3) {
        node.nodeValue = String(value);
      } else {
        node.childNodes = value ? [createMiniText(String(value), node.ownerDocument)] : [];
      }
    },
    appendChild(child: MiniNode) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = node;
      node.childNodes.push(child);
      return child;
    },
    removeChild(child: MiniNode) {
      const index = node.childNodes.indexOf(child);
      if (index >= 0) {
        node.childNodes.splice(index, 1);
        child.parentNode = null;
      }
      return child;
    },
    insertBefore(child: MiniNode, before: MiniNode | null) {
      if (!before) return node.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = node;
      const index = node.childNodes.indexOf(before);
      node.childNodes.splice(index >= 0 ? index : node.childNodes.length, 0, child);
      return child;
    },
    setAttribute(name: string, value: string) {
      node.attributes.set(name, String(value));
    },
    removeAttribute(name: string) {
      node.attributes.delete(name);
    },
    addEventListener(type, listen) {
      if (type === 'load') node.load = () => listen({ type, target: node });
    },
    removeEventListener() {},
    contains(other: MiniNode | null) {
      let current = other;
      while (current) {
        if (current === node) return true;
        current = current.parentNode;
      }
      return false;
    },
  };
  return node;
}

function createMiniText(text: string, doc: MiniDocument | null): MiniNode {
  const node = createMiniNode('#text', 3, doc);
  node.nodeValue = text;
  return node;
}

function installDom() {
  const doc: MiniDocument = {
    nodeType: 9,
    nodeName: '#document',
    defaultView: null,
    documentElement: null,
    body: null,
    activeElement: null,
    createElement: (tag) => createMiniNode(tag, 1, doc),
    createTextNode: (text) => createMiniText(text, doc),
    createComment: (text) => {
      const node = createMiniNode('#comment', 8, doc);
      node.nodeValue = text;
      return node;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const html = createMiniNode('html', 1, doc);
  const body = createMiniNode('body', 1, doc);
  html.appendChild(body);
  doc.documentElement = html;
  doc.body = body;

  class MockNode {
    static ELEMENT_NODE = 1;
  }
  const win = {
    document: doc,
    addEventListener() {},
    removeEventListener() {},
    Node: MockNode,
    HTMLIFrameElement: class {},
    setTimeout,
    clearTimeout,
    requestAnimationFrame: vi.fn(() => 1),
    cancelAnimationFrame: vi.fn(),
  };
  doc.defaultView = win;

  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    value: true,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', {
    value: doc,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Node', {
    value: MockNode,
    configurable: true,
    writable: true,
  });

  const container = createMiniNode('div', 1, doc);
  body.appendChild(container);
  function iframes(node: MiniNode = container): MiniNode[] {
    return node.nodeName === 'IFRAME' ? [node] : node.childNodes.flatMap(iframes);
  }
  return { container: container as unknown as Element, iframes };
}

async function createPreviewWork(id: string, htmlPath?: string) {
  const assetId = `vid-${id}`;
  const durationTicks = 20 * TICKS_PER_SECOND;
  const work: ProjectedWork = {
    schemaVersion: 1,
    metadata: { id: `work-${id}`, title: `旧帧滞留测试-${id}` },
    aspectRatio: '16:9',
    fps: { numerator: 30, denominator: 1 },
    visualTheme: {
      background: '#000000',
      foreground: '#ffffff',
      accent: '#3b82f6',
      fontFamily: 'sans-serif',
    },
    assets: [
      {
        id: assetId,
        kind: 'video',
        sha256: 'a'.repeat(64),
        durationTicks,
        licenseStatus: 'owned',
        location: { kind: 'archived', path: 'assets/demo.mp4' },
      },
    ],
    tracks: [
      {
        id: 'main',
        kind: 'main',
        title: '主画',
        clips: [
          {
            id: 'clip-1',
            title: '视频片段',
            range: { startTick: 0, endTick: durationTicks },
            cues: [],
            aspectOverrides: {},
            activeTakeId: 'take-1',
            takes: [
              {
                id: 'take-1',
                label: '原片',
                payload: htmlPath
                  ? { kind: 'custom_scene', runtime: 'html', path: htmlPath, props: {} }
                  : { kind: 'media', assetId, stream: 'visual' },
              },
            ],
            locks: { locked: false, elementIds: [] },
            effects: [],
            provenance: [],
          },
        ],
      },
    ],
    transitions: [],
    annotations: [],
    audioMix: { duckingEnabled: true, duckingGainDb: -8 },
    pronunciationDict: [],
  };
  const timeline = {
    clips: [
      {
        clipId: 'clip-1',
        trackId: 'main',
        range: { startTick: 0, endTick: durationTicks },
        startFrame: 0,
        endFrame: 600,
      },
    ],
    unresolved: [],
  };
  return { assetId, work, scene: await prepareWorkScenes(work, timeline), timeline };
}

function Harness(props: {
  work: ProjectedWork;
  scene: PreparedWorkScenes;
  frame: number;
  playing?: boolean;
  onState: (state: ReturnType<typeof useSceneFrame>) => void;
}) {
  const state = useSceneFrame(
    props.work,
    props.scene,
    props.frame,
    props.playing ?? false,
    { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 },
    vi.fn(),
  );
  props.onState(state);
  return <div>{state.svg}</div>;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Object.defineProperty(globalThis, 'document', {
    value: originalDocument,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: originalWindow,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Node', {
    value: originalNode,
    configurable: true,
    writable: true,
  });
});

it('等待少于 STALE_FRAME_HOLD_MS 时保持旧帧，超过上限切到「素材帧待解码」，等待结束后恢复正常逻辑', async () => {
  expect(STALE_FRAME_HOLD_MS).toBe(1_000);
  vi.useFakeTimers();
  const { container } = installDom();
  const { assetId, work, scene } = await createPreviewWork('hold-cap');
  const frame30Image = `data:image/jpeg;base64,${btoa('FRAME-30')}`;
  const frame360Image = `data:image/jpeg;base64,${btoa('FRAME-360')}`;
  const frame420Image = `data:image/jpeg;base64,${btoa('FRAME-420')}`;

  let currentMedia: ReturnType<typeof media.useMediaFrames> = {
    pending: false,
    frames: { [assetId]: { 30: frame30Image } },
    sizes: { [assetId]: { widthPx: 1920, heightPx: 1080 } },
  };
  vi.spyOn(media, 'useMediaFrames').mockImplementation(() => currentMedia);

  let latest: ReturnType<typeof useSceneFrame> | undefined;
  const onState = (state: ReturnType<typeof useSceneFrame>) => {
    latest = state;
  };
  const root = createRoot(container);

  try {
    // 1. F30 解码就绪，画面显示 F30
    await act(async () => {
      root.render(<Harness work={work} scene={scene} frame={30} onState={onState} />);
    });
    expect(latest?.svg).toContain(frame30Image);
    expect(latest?.svg).not.toContain('素材帧待解码');
    expect(latest?.scene).toBe(scene);

    // 2. 拖到 F180 进入等待（pending=true）：500 ms 后继续拖到 F360 会重置单请求计时器，
    //    在 F360 上等待满 999 ms 仍保持 F30 旧帧，满 1000 ms 才切到占位
    currentMedia = { pending: true, frames: {}, sizes: {} };
    await act(async () => {
      root.render(<Harness work={work} scene={scene} frame={180} onState={onState} />);
    });
    expect(latest?.svg).toContain(frame30Image);
    expect(latest?.svg).not.toContain('素材帧待解码');

    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    // 请求帧变化（F180 -> F360）时重置单个取帧请求的滞留计时器
    await act(async () => {
      root.render(<Harness work={work} scene={scene} frame={360} onState={onState} />);
    });
    await act(async () => {
      vi.advanceTimersByTime(STALE_FRAME_HOLD_MS - 1);
    });
    expect(latest?.svg).toContain(frame30Image);
    expect(latest?.svg).not.toContain('素材帧待解码');

    // 3. F360 单个请求挂起到达 1000 ms：切到当前帧不含媒体帧的「素材帧待解码」占位，不再显示 F30
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(latest?.svg).toContain('素材帧待解码');
    expect(latest?.svg).not.toContain(frame30Image);
    expect(latest?.scene).toBe(scene);

    // 4. 等待结束后恢复正常逻辑：显示 F360 真实画面，且下次等待重新享有完整 1000 ms 旧帧窗口
    currentMedia = {
      pending: false,
      frames: { [assetId]: { 360: frame360Image } },
      sizes: { [assetId]: { widthPx: 1920, heightPx: 1080 } },
    };
    await act(async () => {
      root.render(<Harness work={work} scene={scene} frame={360} onState={onState} />);
    });
    expect(latest?.svg).toContain(frame360Image);
    expect(latest?.svg).not.toContain('素材帧待解码');

    // 再次拖动到 F420 进入等待：前 999 ms 保持 F360 旧帧，第 1000 ms 切占位，完成后显示 F420
    currentMedia = { pending: true, frames: {}, sizes: {} };
    await act(async () => {
      root.render(<Harness work={work} scene={scene} frame={420} onState={onState} />);
    });
    await act(async () => {
      vi.advanceTimersByTime(STALE_FRAME_HOLD_MS - 1);
    });
    expect(latest?.svg).toContain(frame360Image);
    expect(latest?.svg).not.toContain('素材帧待解码');

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(latest?.svg).toContain('素材帧待解码');
    expect(latest?.svg).not.toContain(frame360Image);

    currentMedia = {
      pending: false,
      frames: { [assetId]: { 420: frame420Image } },
      sizes: { [assetId]: { widthPx: 1920, heightPx: 1080 } },
    };
    await act(async () => {
      root.render(<Harness work={work} scene={scene} frame={420} onState={onState} />);
    });
    expect(latest?.svg).toContain(frame420Image);
    expect(latest?.svg).not.toContain('素材帧待解码');
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
});

it('首帧等待与换场景等待超过 STALE_FRAME_HOLD_MS 时保持既有行为不变', async () => {
  vi.useFakeTimers();
  const { container } = installDom();
  const sceneA = await createPreviewWork('scene-a');
  const sceneB = await createPreviewWork('scene-b');
  const frameAImage = `data:image/jpeg;base64,${btoa('SCENE-A-FRAME')}`;

  let currentMedia: ReturnType<typeof media.useMediaFrames> = {
    pending: true,
    frames: {},
    sizes: {},
  };
  vi.spyOn(media, 'useMediaFrames').mockImplementation(() => currentMedia);

  let latest: ReturnType<typeof useSceneFrame> | undefined;
  const onState = (state: ReturnType<typeof useSceneFrame>) => {
    latest = state;
  };
  const root = createRoot(container);

  try {
    // 1. 首帧等待（尚无历史完整帧）：超过 1000 ms 仍不提前输出占位文档
    await act(async () => {
      root.render(<Harness work={sceneA.work} scene={sceneA.scene} frame={0} onState={onState} />);
    });
    await act(async () => {
      vi.advanceTimersByTime(STALE_FRAME_HOLD_MS + 500);
    });
    expect(latest?.svg).toBe('');
    expect(latest?.scene).toBeUndefined();

    // 2. 场景 A 首帧就绪后切换到场景 B 并等待超过 1000 ms：仍保持场景 A 避免提前切换 iframe key
    currentMedia = {
      pending: false,
      frames: { [sceneA.assetId]: { 0: frameAImage } },
      sizes: { [sceneA.assetId]: { widthPx: 1920, heightPx: 1080 } },
    };
    await act(async () => {
      root.render(<Harness work={sceneA.work} scene={sceneA.scene} frame={0} onState={onState} />);
    });
    expect(latest?.svg).toContain(frameAImage);
    expect(latest?.scene).toBe(sceneA.scene);

    currentMedia = { pending: true, frames: {}, sizes: {} };
    await act(async () => {
      root.render(<Harness work={sceneB.work} scene={sceneB.scene} frame={0} onState={onState} />);
    });
    await act(async () => {
      vi.advanceTimersByTime(STALE_FRAME_HOLD_MS + 500);
    });
    expect(latest?.svg).toContain(frameAImage);
    expect(latest?.scene).toBe(sceneA.scene);
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
});

it('帧号不停变化、持续 3 秒的连续拖动全程保留最后一张完整画面，不出现占位', async () => {
  vi.useFakeTimers();
  const { container } = installDom();
  const { assetId, work, scene } = await createPreviewWork('continuous-scrub');
  const frame10Image = `data:image/jpeg;base64,${btoa('FRAME-10')}`;

  let currentMedia: ReturnType<typeof media.useMediaFrames> = {
    pending: false,
    frames: { [assetId]: { 10: frame10Image } },
    sizes: { [assetId]: { widthPx: 1920, heightPx: 1080 } },
  };
  vi.spyOn(media, 'useMediaFrames').mockImplementation(() => currentMedia);

  let latest: ReturnType<typeof useSceneFrame> | undefined;
  const onState = (state: ReturnType<typeof useSceneFrame>) => {
    latest = state;
  };
  const root = createRoot(container);

  try {
    await act(async () => {
      root.render(<Harness work={work} scene={scene} frame={10} onState={onState} />);
    });
    expect(latest?.svg).toContain(frame10Image);
    expect(latest?.svg).not.toContain('素材帧待解码');

    // 模拟每 200 ms 切换一次目标帧，持续 3000 ms（远超 1000 ms 上限）
    currentMedia = { pending: true, frames: {}, sizes: {} };
    for (let step = 1; step <= 15; step += 1) {
      await act(async () => {
        root.render(<Harness work={work} scene={scene} frame={10 + step * 15} onState={onState} />);
      });
      await act(async () => {
        vi.advanceTimersByTime(200);
      });
      expect(latest?.svg).toContain(frame10Image);
      expect(latest?.svg).not.toContain('素材帧待解码');
    }
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
});

it('连续拖动后停在某一帧挂起 1 秒时切到「素材帧待解码」占位', async () => {
  vi.useFakeTimers();
  const { container } = installDom();
  const { assetId, work, scene } = await createPreviewWork('scrub-then-stall');
  const frame20Image = `data:image/jpeg;base64,${btoa('FRAME-20')}`;

  let currentMedia: ReturnType<typeof media.useMediaFrames> = {
    pending: false,
    frames: { [assetId]: { 20: frame20Image } },
    sizes: { [assetId]: { widthPx: 1920, heightPx: 1080 } },
  };
  vi.spyOn(media, 'useMediaFrames').mockImplementation(() => currentMedia);

  let latest: ReturnType<typeof useSceneFrame> | undefined;
  const onState = (state: ReturnType<typeof useSceneFrame>) => {
    latest = state;
  };
  const root = createRoot(container);

  try {
    await act(async () => {
      root.render(<Harness work={work} scene={scene} frame={20} onState={onState} />);
    });
    expect(latest?.svg).toContain(frame20Image);

    // 先连续拖动 1.5 秒（每 300 ms 换一帧），全程保持 F20
    currentMedia = { pending: true, frames: {}, sizes: {} };
    for (let step = 1; step <= 5; step += 1) {
      await act(async () => {
        root.render(<Harness work={work} scene={scene} frame={20 + step * 20} onState={onState} />);
      });
      await act(async () => {
        vi.advanceTimersByTime(300);
      });
      expect(latest?.svg).toContain(frame20Image);
      expect(latest?.svg).not.toContain('素材帧待解码');
    }

    // 停在 F240：挂起 999 ms 时仍保持 F20，满 1000 ms 切到占位
    await act(async () => {
      root.render(<Harness work={work} scene={scene} frame={240} onState={onState} />);
    });
    await act(async () => {
      vi.advanceTimersByTime(STALE_FRAME_HOLD_MS - 1);
    });
    expect(latest?.svg).toContain(frame20Image);
    expect(latest?.svg).not.toContain('素材帧待解码');

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(latest?.svg).toContain('素材帧待解码');
    expect(latest?.svg).not.toContain(frame20Image);
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
});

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
  const { container, iframes } = installDom();
  const root = createRoot(container);
  return { preparation, bridge, readHtmlLayout, iframes, root };
}

const paper = `export function renderFrame({timeSec,localFrame,motion}) {
  return {html:'<div>纸卡 '+localFrame+'</div>',camera:motion.cameraSequence(timeSec,[{at:0},{at:1,zoom:2}])}
}`;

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
