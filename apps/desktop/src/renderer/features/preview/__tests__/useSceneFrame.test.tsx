import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { TICKS_PER_SECOND } from '@linetest/contracts';
import {
  prepareWorkScenes,
  type PreparedWorkScenes,
  type ProjectedWork,
} from '@linetest/scene-runtime';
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
  addEventListener: () => void;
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
    addEventListener() {},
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
  return { container: container as unknown as Element };
}

async function createVideoWork(id: string) {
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
                payload: { kind: 'media', assetId, stream: 'visual' },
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
  const scene = await prepareWorkScenes(work, {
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
  });
  return { assetId, work, scene };
}

function Harness(props: {
  work: ProjectedWork;
  scene: PreparedWorkScenes;
  frame: number;
  onState: (state: ReturnType<typeof useSceneFrame>) => void;
}) {
  const state = useSceneFrame(
    props.work,
    props.scene,
    props.frame,
    false,
    { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 },
    null,
    undefined,
    vi.fn(),
  );
  props.onState(state);
  return <div>{state.svg}</div>;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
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
  const { assetId, work, scene } = await createVideoWork('hold-cap');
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
  const sceneA = await createVideoWork('scene-a');
  const sceneB = await createVideoWork('scene-b');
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
  const { assetId, work, scene } = await createVideoWork('continuous-scrub');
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
  const { assetId, work, scene } = await createVideoWork('scrub-then-stall');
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
