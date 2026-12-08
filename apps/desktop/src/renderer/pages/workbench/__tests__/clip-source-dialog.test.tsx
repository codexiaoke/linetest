import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ClipView } from '../../../shared/model';
import { SceneBridge, SceneBridgeContext } from '../../../shared/state';
import { ClipSourceDialog } from '../ClipSourceDialog';

function makeCustomClip(locked = false): ClipView {
  return {
    id: 'clip-world1',
    title: '第一世界 · 星夜许愿池',
    range: { startTick: 0, endTick: 60000 },
    cues: [],
    aspectOverrides: {},
    takes: [
      {
        id: 't1',
        label: '一镜到底',
        payload: {
          kind: 'custom_scene',
          path: 'scenes/world1.ts',
          runtime: 'canvas2d',
          props: {},
        },
      },
    ],
    activeTakeId: 't1',
    effects: [],
    locks: { locked, elementIds: [] },
    provenance: [],
  };
}

describe('ClipSourceDialog 与 SceneBridge 源码读写', () => {
  it('custom_scene 片段弹出宽幅源码窗口并按锁定态控制编辑入口', () => {
    const bridge = new SceneBridge({
      readCustomScene: vi.fn(async () => ''),
      readCustomSceneSource: vi.fn(async () => 'export function renderFrame() {}'),
      saveCustomSceneSource: vi.fn(async () => {}),
    });

    const editableHtml = renderToStaticMarkup(
      <SceneBridgeContext.Provider value={bridge}>
        <ClipSourceDialog clip={makeCustomClip(false)} editable close={vi.fn()} />
      </SceneBridgeContext.Provider>,
    );
    expect(editableHtml).toContain('画面源码 · 第一世界 · 星夜许愿池');
    expect(editableHtml).toContain('scenes/world1.ts');
    expect(editableHtml).toContain('custom_scene · canvas2d');
    expect(editableHtml).toContain('编辑源码');

    const lockedHtml = renderToStaticMarkup(
      <SceneBridgeContext.Provider value={bridge}>
        <ClipSourceDialog clip={makeCustomClip(true)} editable close={vi.fn()} />
      </SceneBridgeContext.Provider>,
    );
    expect(lockedHtml).not.toContain('编辑源码');
  });

  it('非 custom_scene 片段直接展示结构化 JSON 定义并支持复制 JSON', () => {
    const narrationClip: ClipView = {
      ...makeCustomClip(false),
      id: 'clip-voice',
      title: '第一句旁白',
      takes: [
        {
          id: 'tv',
          label: '旁白',
          payload: { kind: 'narration', text: '测试台词', words: [] },
        },
      ],
      activeTakeId: 'tv',
    };
    const html = renderToStaticMarkup(
      <ClipSourceDialog clip={narrationClip} editable close={vi.fn()} />,
    );
    expect(html).toContain('片段定义 · 第一句旁白');
    expect(html).toContain('复制 JSON');
    expect(html).toContain('测试台词');
  });

  it('SceneBridge 保存源码后失效编译缓存并递增修订号通知热刷新', async () => {
    let version = 1;
    const bridge = new SceneBridge({
      readCustomScene: vi.fn(async () => `compiled-v${version}`),
      readCustomSceneSource: vi.fn(async () => `raw-v${version}`),
      saveCustomSceneSource: vi.fn(async () => {
        version += 1;
      }),
    });
    const onRev = vi.fn();
    const unsub = bridge.subscribeRevision(onRev);

    expect(await bridge.readCustomScene('scenes/world1.ts')).toBe('compiled-v1');
    expect(bridge.peekCustomScene('scenes/world1.ts')).toBe('compiled-v1');
    expect(await bridge.readCustomSceneSource('scenes/world1.ts')).toBe('raw-v1');

    await bridge.saveCustomSceneSource('scenes/world1.ts', 'raw-v2');
    expect(bridge.getRevision()).toBe(1);
    expect(onRev).toHaveBeenCalledTimes(1);
    expect(bridge.peekCustomScene('scenes/world1.ts')).toBeUndefined();
    expect(await bridge.readCustomScene('scenes/world1.ts')).toBe('compiled-v2');
    unsub();
  });
});
