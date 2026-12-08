import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { AudioPreviewBridgeContext } from '../../shared/state';

type Playback = {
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
  const [state, setState] = useState<{
    profileId: string;
    status: 'loading' | 'playing' | 'error';
  }>();

  useLayoutEffect(
    () => () => {
      if (!current.current) return;
      closePlayback(current.current);
      current.current = undefined;
    },
    [],
  );

  function stop() {
    if (current.current) closePlayback(current.current);
    current.current = undefined;
    setState(undefined);
  }

  async function play(profileId: string) {
    if (!bridge?.canPreviewSpeech) return;
    stop();
    setState({ profileId, status: 'loading' });
    let playback: Playback | undefined;
    try {
      // 在点击事件内激活音频上下文；合成返回时用户手势可能已经失效。
      playback = { context: new AudioContext() };
      const active = playback;
      current.current = active;
      const result = bridge.previewSpeechProfile(profileId);
      if (!result) throw Error('试听接口不可用');
      const [wav] = await Promise.all([result, active.context.resume()]);
      if (current.current !== active) return;
      const buffer = await active.context.decodeAudioData(Uint8Array.from(wav.bytes).buffer);
      if (current.current !== active) return;
      const source = active.context.createBufferSource();
      active.source = source;
      source.buffer = buffer;
      source.connect(active.context.destination);
      source.onended = () => {
        if (current.current === active) stop();
      };
      source.start();
      setState({ profileId, status: 'playing' });
    } catch {
      if (playback !== current.current) return;
      stop();
      setState({ profileId, status: 'error' });
    }
  }

  return { available: Boolean(bridge?.canPreviewSpeech), state, play, stop };
}
