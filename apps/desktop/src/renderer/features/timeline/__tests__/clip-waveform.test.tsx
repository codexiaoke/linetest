import { Activity, act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { AssetRecord } from '@linetest/contracts';
import { AssetCache, AssetReaderContext } from '../../../shared/state';
import { installReactDomShim, restoreReactDomShim } from '../../../shared/testing/mini-dom';
import { useClipWaveform } from '../useClipWaveform';

it('时间轴恢复时不重复请求相同波形，移除素材或更换指纹立即清空旧结果', async () => {
  const { container } = installReactDomShim();
  const root = createRoot(container);
  const cache = new AssetCache(vi.fn());
  const asset: AssetRecord = {
    id: 'wav',
    kind: 'audio',
    sha256: 'a'.repeat(64),
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/voice.wav' },
    durationTicks: 120_000,
  };
  const peaks = { peaks: [0, 1], durationSeconds: 2 };
  const read = vi.spyOn(cache.get(asset), 'waveform').mockResolvedValue(peaks);
  const other = { ...asset, sha256: 'b'.repeat(64) };
  const observed = vi.fn();
  function Probe({ audio }: { audio: AssetRecord | undefined }) {
    const current = useClipWaveform(audio);
    useEffect(() => {
      observed(current);
    }, [current]);
    return null;
  }
  async function show(audio: AssetRecord | undefined, hidden = false) {
    await act(async () => {
      root.render(
        <AssetReaderContext.Provider value={cache}>
          <Activity mode={hidden ? 'hidden' : 'visible'}>
            <Probe audio={audio} />
          </Activity>
        </AssetReaderContext.Provider>,
      );
    });
  }
  try {
    await show(asset);
    await show(asset, true);
    await show(asset);
    expect(observed).toHaveBeenLastCalledWith(peaks);
    expect(read).toHaveBeenCalledOnce();
    await show(undefined);
    expect(observed).toHaveBeenLastCalledWith(undefined);
    await show(asset);
    expect(read).toHaveBeenCalledTimes(2);
    vi.spyOn(cache.get(other), 'waveform').mockRejectedValue(Error('不可用'));
    await show(other);
    expect(observed).toHaveBeenLastCalledWith(undefined);
  } finally {
    await act(() => root.unmount());
    vi.restoreAllMocks();
    restoreReactDomShim();
  }
});
