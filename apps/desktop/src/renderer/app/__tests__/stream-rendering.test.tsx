import { act, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import {
  WorkbenchSnapshotSchema,
  type DesktopBridgeApi,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import { fixture } from '../../shared/testing';
import { installReactDomShim, restoreReactDomShim } from '../../shared/testing/mini-dom';
import { DesktopApp } from '../DesktopApp';

const renders = vi.hoisted(() => ({
  PreviewMonitor: vi.fn(() => null),
  TimelinePanel: vi.fn(() => null),
  ResourcePanel: vi.fn(() => null),
  TopToolbar: vi.fn(() => null),
  ConversationBlockRow: vi.fn(({ block }: { block: { id: string } }) => block.id),
}));

// 保留生产组件的 memo 边界及真实父级，只替换边界内的绘制，避免依赖浏览器媒体设施。
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    memo(component: ComponentType, compare?: () => boolean) {
      const probe = Object.hasOwn(renders, component.name)
        ? renders[component.name as keyof typeof renders]
        : undefined;
      return probe ? react.memo(probe) : react.memo(component, compare);
    },
  };
});

afterEach(restoreReactDomShim);

function stream(text: string) {
  const base = fixture('base');
  return WorkbenchSnapshotSchema.parse({
    ...base,
    session: {
      ...base.session,
      prompting: true,
      messages: [
        ...base.session.messages,
        { role: 'user', id: 'prompt', items: [{ kind: 'text', text: '继续' }] },
        { role: 'agent', id: 'tail', items: [{ kind: 'text', text }] },
      ],
    },
  });
}

it('桌面端连续接收 20 份完整流式快照，只刷新尾回合，面板在相关字段变化时才更新', async () => {
  const { container } = installReactDomShim();
  Object.assign(window, { location: { search: '' } });
  Object.assign(document, {
    createElementNS: (_: string, tag: string) => document.createElement(tag),
  });
  vi.stubGlobal('requestAnimationFrame', window.requestAnimationFrame);
  vi.stubGlobal('cancelAnimationFrame', window.cancelAnimationFrame);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  let push: (next: WorkbenchSnapshot) => void = () => {
    throw Error('尚未订阅');
  };
  const bridge: DesktopBridgeApi = {
    getSnapshot: async () => stream('开始'),
    dispatch: vi.fn(),
    subscribeSnapshot(listener) {
      push = listener;
      return vi.fn();
    },
  };
  const root = createRoot(container);
  try {
    await act(async () => root.render(<DesktopApp bridge={bridge} />));
    const { PreviewMonitor, TimelinePanel, ResourcePanel, TopToolbar, ConversationBlockRow } =
      renders;
    const panels = [PreviewMonitor, TimelinePanel, ResourcePanel, TopToolbar];
    for (const panel of panels) expect(panel).toHaveBeenCalledOnce();
    expect(ConversationBlockRow.mock.calls.map(([props]) => props.block.id)).toContain('reply');
    ConversationBlockRow.mockClear();
    for (let i = 1; i <= 20; i++) {
      await act(async () => push(stream('开始' + '写'.repeat(i))));
    }
    expect(ConversationBlockRow.mock.calls.map(([props]) => props.block.id)).toEqual(
      Array(20).fill('tail'),
    );
    for (const panel of panels) expect(panel).toHaveBeenCalledOnce();
    const next = stream('完成');
    await act(async () => push({ ...next, undoCount: 1, importNotice: '导入完成' }));
    expect(TopToolbar).toHaveBeenCalledTimes(2);
    expect(ResourcePanel).toHaveBeenCalledTimes(2);
    const { view } = next;
    if (view.status !== 'base') throw Error();
    const work = { ...view.work, metadata: { ...view.work.metadata, title: '新标题' } };
    await act(async () => push({ ...next, view: { ...view, work } }));
    expect(PreviewMonitor).toHaveBeenCalledTimes(2);
    expect(TimelinePanel).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
  }
});
