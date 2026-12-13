import { userError } from '../../shared/model';
import { useContext, useEffect, useRef, useState } from 'react';
import type { AssetRecord } from '@linetest/contracts';
import { AssetReaderContext, AudioPreviewBridgeContext } from '../../shared/state';

type PreviewState =
  { status: 'idle'; error?: string } | { status: 'loading' | 'playing'; key: string };

function stopSource(source: AudioBufferSourceNode) {
  source.onended = null;
  try {
    source.stop();
  } finally {
    source.disconnect();
  }
}

/** 抽屉复用一个输出上下文，切换或取消试听时只允许最新请求启动音源。 */
export function useAudioPreview() {
  const cache = useContext(AssetReaderContext);
  const bridge = useContext(AudioPreviewBridgeContext);
  const [state, setState] = useState<PreviewState>({ status: 'idle' });
  const context = useRef<AudioContext | null>(null);
  const active = useRef<{ key: string; source?: AudioBufferSourceNode } | null>(null);

  useEffect(() => {
    return () => {
      const request = active.current;
      active.current = null;
      if (request?.source) stopSource(request.source);
      // 组件拥有上下文，停止输出后释放设备；未结束的解码不能再创建音源。
      const audio = context.current;
      context.current = null;
      if (audio) void audio.close().catch(() => undefined);
    };
  }, []);

  function stop() {
    const request = active.current;
    active.current = null;
    if (request?.source) stopSource(request.source);
    setState({ status: 'idle' });
  }

  async function toggle(key: string, load: (audio: AudioContext) => Promise<AudioBuffer>) {
    const same = active.current?.key === key;
    stop();
    if (same) return;

    const request: NonNullable<typeof active.current> = { key };
    active.current = request;
    setState({ status: 'loading', key });
    try {
      const audio = (context.current ??= new AudioContext());
      // 在点击的激活窗口内恢复设备，读取与解码可并行进行。
      const [, buffer] = await Promise.all([
        audio.state === 'running' ? undefined : audio.resume(),
        load(audio),
      ]);
      if (active.current !== request) return;
      const source = audio.createBufferSource();
      source.buffer = buffer;
      source.connect(audio.destination);
      source.onended = () => {
        if (active.current !== request) return;
        source.onended = null;
        source.disconnect();
        active.current = null;
        setState({ status: 'idle' });
      };
      try {
        source.start();
      } catch (error) {
        source.onended = null;
        source.disconnect();
        throw error;
      }
      request.source = source;
      setState({ status: 'playing', key });
    } catch (error) {
      if (active.current !== request) return;
      active.current = null;
      const detail = userError(error);
      setState({ status: 'idle', error: '无法试听：' + detail });
    }
  }

  return {
    canPreviewAsset: Boolean(cache),
    canPreviewPreset: Boolean(bridge?.canPreviewPreset),
    playingKey: state.status === 'playing' ? state.key : null,
    loadingKey: state.status === 'loading' ? state.key : null,
    error: state.status === 'idle' ? (state.error ?? null) : null,
    stop,
    toggleAsset: (asset: AssetRecord) =>
      toggle('asset:' + asset.id, async () => {
        if (!cache) throw new Error('当前宿主无法读取音频素材');
        return cache.get(asset).audio();
      }),
    togglePreset: (kind: 'sfx' | 'bgm', presetId: string) =>
      toggle(kind + ':' + presetId, async (audio) => {
        const pending = bridge?.previewAudioPreset(kind, presetId);
        if (!pending) throw new Error('当前宿主未接通预设试听');
        const { bytes } = await pending;
        return audio.decodeAudioData(new Uint8Array(bytes).buffer);
      }),
  };
}
