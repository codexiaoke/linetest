import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { captureFixture } from '../../../shared/testing';
import { CaptureBridge, CaptureBridgeContext } from '../../../shared/state';
import { TimelinePanel } from '../TimelinePanel';

it('仅所选录制片段含等待区间时显示裁剪按钮，片段和元素定稿都禁用操作', async () => {
  const { asset, clip, view, events } = captureFixture();
  const bridge = new CaptureBridge({ readCaptureEvents: async () => events }, vi.fn());
  await bridge.readCaptureEvents(asset);
  const draw = (selected: typeof clip | undefined, path = asset.location.path) =>
    renderToStaticMarkup(
      <CaptureBridgeContext.Provider value={bridge}>
        <TimelinePanel
          view={{
            ...view,
            work: { ...view.work, assets: [{ ...asset, location: { kind: 'archived', path } }] },
          }}
          clip={selected}
          tick={0}
          select={vi.fn()}
          seek={vi.fn()}
          send={vi.fn()}
        />
      </CaptureBridgeContext.Provider>,
    );
  expect(draw(clip)).toMatch(/<button (?![^>]*disabled)[^>]*>裁剪等待 \(1\)<\/button>/);
  for (const locks of [
    { locked: true, elementIds: [] },
    { locked: false, elementIds: ['item'] },
  ])
    expect(draw({ ...clip, locks })).toMatch(
      /<button [^>]*disabled=""[^>]*>裁剪等待 \(1\)<\/button>/,
    );
  expect(draw(undefined)).not.toContain('裁剪等待');
  expect(draw(clip, 'assets/ordinary.mp4')).not.toContain('裁剪等待');
  const empty = new CaptureBridge(
    { readCaptureEvents: async () => ({ ...events, idleSpans: [] }) },
    vi.fn(),
  );
  await empty.readCaptureEvents(asset);
  expect(
    renderToStaticMarkup(
      <CaptureBridgeContext.Provider value={empty}>
        <TimelinePanel
          view={view}
          clip={clip}
          tick={0}
          select={vi.fn()}
          seek={vi.fn()}
          send={vi.fn()}
        />
      </CaptureBridgeContext.Provider>,
    ),
  ).not.toContain('裁剪等待');
});
