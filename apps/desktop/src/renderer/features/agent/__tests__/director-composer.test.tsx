import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { promptReferenceKey } from '@linetest/contracts';
import { installReactDomShim, restoreReactDomShim } from '../../../shared/testing/mini-dom';
import { useDirectorComposer } from '../composer/useDirectorComposer';

afterEach(restoreReactDomShim);

const range = {
  kind: 'range',
  range: { startTick: 2_130_000, endTick: 2_652_000 },
  label: '35.5–44.2 秒',
} as const;
const clip = { kind: 'clip', clipId: 'intro', label: '片头' } as const;

async function mountComposer() {
  const { container } = installReactDomShim();
  const root = createRoot(container);
  const reveal = vi.fn();
  let composer: ReturnType<typeof useDirectorComposer>;
  function Probe() {
    composer = useDirectorComposer(reveal);
    return null;
  }
  await act(() => root.render(<Probe />));
  return { current: () => composer, unmount: () => act(() => root.unmount()) };
}

it('发送后选区不随快照刷新回填，手动移除的片段仍隐藏，重新选择可以再发', async () => {
  const { current, unmount } = await mountComposer();
  try {
    const { api } = current();
    await act(() => api.setSelectionReferences([clip, range]));
    await act(() => current().remove(promptReferenceKey(clip)));
    expect(current().references).toEqual([range]);
    await act(() => current().sent());
    expect(current().references).toEqual([]);
    expect(current().selectedKeys.size).toBe(0);
    await act(() => api.setSelectionReferences([{ ...clip, label: '新片头' }, { ...range }]));
    expect(current().references).toEqual([]);
    await act(() => api.setSelectionReferences([]));
    await act(() => api.setSelectionReferences([range]));
    expect(current().references).toEqual([range]);
  } finally {
    await unmount();
  }
});

it('排队回执只清除持续选中的旧引用，保留等待时重新选中的同一时间段', async () => {
  const { current, unmount } = await mountComposer();
  try {
    const { api } = current();
    await act(() => api.setSelectionReferences([clip, range]));
    const queued = current();
    const renamed = { ...clip, label: '新片头' };
    await act(() => api.setSelectionReferences([renamed]));
    expect(current().references).toEqual([renamed]);
    await act(() => api.setSelectionReferences([{ ...renamed }, { ...range }]));
    await act(() => queued.sent());
    expect(current().references).toEqual([range]);
    expect(current().selectedKeys).toEqual(new Set([promptReferenceKey(range)]));
  } finally {
    await unmount();
  }
});
