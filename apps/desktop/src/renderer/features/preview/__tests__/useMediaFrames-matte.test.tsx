import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { AssetMatteRequest } from '@linetest/contracts';
import { inlineMediaImageKey, type InlineMediaRequest } from '@linetest/scene-runtime';
import { AssetCache, AssetReaderContext } from '../../../shared/state';
import { useMediaFrames } from '../useMediaFrames';
import {
  flushMicrotasks,
  installReactDomShim,
  makeVideoWorkAndFrame,
  restoreReactDomShim,
} from './mini-dom-test-helpers';

afterEach(() => restoreReactDomShim());

it('同一视频原图、透明前景和遮罩分槽，画质变动触发读取，跳回旧帧复用 PNG', async () => {
  const { container } = installReactDomShim({
    onVideoSrcSet: (video) => queueMicrotask(() => video.emitLoaded()),
  });
  const readAssetMatte = vi.fn(async (request: AssetMatteRequest) => ({
    mimeType: 'image/png',
    bytes: Uint8Array.of(
      request.frameIndex,
      request.matte === 'mask' ? 2 : 1,
      request.matteQuality === 'hair' ? 3 : 0,
    ),
  }));
  Object.assign(window, { linetest: { readAssetMatte } });
  const root = createRoot(container);
  const report = vi.fn();
  const cache = new AssetCache(vi.fn());
  const assetId = 'presenter';
  const { work, evaluated } = makeVideoWorkAndFrame(assetId, '7'.repeat(64), 4);
  function Preview({ refData }: { refData: InlineMediaRequest }) {
    const layers = evaluated.layers.map((layer) => ({ ...layer, inlineMedia: [refData, refData] }));
    const result = useMediaFrames(work, { ...evaluated, layers }, report);
    const key = inlineMediaImageKey(refData);
    return (
      <div>
        {result.frames[assetId]?.[4] ? 'original ' : ''}
        {result.frames[key]?.[refData.sourceFrame]}
      </div>
    );
  }
  async function show(frame: number, matte: 'foreground' | 'mask', hair = false) {
    const refData: InlineMediaRequest = {
      assetId,
      token: 'lt-asset://presenter?matte=' + matte,
      sourceFrame: frame,
      sourceTick: frame * 2000,
      matte,
      ...(hair ? { matteQuality: 'hair' } : {}),
    };
    await act(async () => {
      root.render(
        <AssetReaderContext.Provider value={cache}>
          <Preview refData={refData} />
        </AssetReaderContext.Provider>,
      );
      await flushMicrotasks();
    });
    return container.textContent;
  }
  try {
    expect(await show(4, 'foreground')).toBe('original data:image/png;base64,BAEA');
    expect(readAssetMatte).toHaveBeenCalledExactlyOnceWith({
      assetId,
      frameIndex: 4,
      matte: 'foreground',
    });
    expect(await show(4, 'foreground', true)).toBe('original data:image/png;base64,BAED');
    expect(await show(4, 'mask', true)).toBe('original data:image/png;base64,BAID');
    expect(await show(5, 'mask', true)).toBe('original data:image/png;base64,BQID');
    expect(await show(4, 'foreground')).toBe('original data:image/png;base64,BAEA');
    expect(readAssetMatte).toHaveBeenCalledTimes(4);
    expect(report).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});
