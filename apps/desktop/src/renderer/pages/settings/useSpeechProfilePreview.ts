import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import { AudioPreviewBridgeContext } from '../../shared/state';

type Playback = {
  profileId: string;
  context: AudioContext;
  source?: AudioBufferSourceNode;
};

function closePlayback(playback: Playback) {
  if (playback.source) {
    playback.source.onended = null;
    playback.source.disconnect();
  }
  void playback.context.close().catch(() => undefined);
}

/** 整个设置分区只持有一个试听上下文，切换或离开分区时丢弃迟到的音频并释放设备。 */
export function useSpeechProfilePreview() {
  const bridge = useContext(AudioPreviewBridgeContext);
  const current = useRef<Playback | undefined>(undefined);
  const requestId = useRef(0);
  const [state, setState] = useState<{
    profileId: string;
    status: 'loading' | 'playing' | 'error';
  }>();

  const release = useCallback(() => {
    requestId.current++;
    const playback = current.current;
    current.current = undefined;
    if (!playback) return;
    closePlayback(playback);
    // 仅加载中的试听需要跨进程取消，NUL 由宿主解释为停止指令。
    if (!playback.source)
      void bridge?.previewSpeechProfile(playback.profileId, '\0')?.catch(() => undefined);
  }, [bridge]);
  useLayoutEffect(() => release, [release]);

  function stop() {
    release();
    setState(undefined);
  }

  async function play(profileId: string) {
    if (!bridge?.canPreviewSpeech) return;
    stop();
    const id = requestId.current;
    setState({ profileId, status: 'loading' });
    try {
      // 在点击事件内激活音频上下文；合成返回时用户手势可能已经失效。
      const active: Playback = { profileId, context: new AudioContext() };
      current.current = active;
      const result = bridge.previewSpeechProfile(profileId);
      if (!result) throw Error('试听接口不可用');
      const [wav] = await Promise.all([result, active.context.resume()]);
      if (requestId.current !== id) return;
      const buffer = await active.context.decodeAudioData(Uint8Array.from(wav.bytes).buffer);
      if (requestId.current !== id) return;
      const source = active.context.createBufferSource();
      active.source = source;
      source.buffer = buffer;
      source.connect(active.context.destination);
      source.onended = () => {
        if (requestId.current === id) stop();
      };
      source.start();
      setState({ profileId, status: 'playing' });
    } catch {
      if (requestId.current !== id) return;
      stop();
      setState({ profileId, status: 'error' });
    }
  }

  return { available: Boolean(bridge?.canPreviewSpeech), state, play, stop };
}
