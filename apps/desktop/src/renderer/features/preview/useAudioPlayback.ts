import { useContext, useEffect } from 'react';
import type { PreparedWorkScenes } from '@linetest/scene-runtime';
import type { AssetRecord, WorkAudioMixConfig } from '@linetest/contracts';
import { AssetReaderContext } from '../../shared/state';
import type { AudioTrackControls } from './audio-schedule';
import { startAudioPlaybackSession } from './audio/audio-playback-runner';

/** 实时音频播放钩子的输入参数。 */
export interface UseAudioPlaybackOptions {
  scene: PreparedWorkScenes | null | undefined;
  assets: readonly AssetRecord[];
  tracks: readonly AudioTrackControls[];
  audioMix: WorkAudioMixConfig | undefined;
  origin: { frame: number; at: number } | null;
  muted: boolean;
  smallSpeaker?: boolean;
  report: (e: unknown) => void;
}

/** 走带与声音共用同一起播时刻。异步读盘或恢复设备后追赶播放头，过期声音不会补播。 */
export function useAudioPlayback({
  scene,
  assets,
  tracks,
  audioMix,
  origin,
  muted,
  smallSpeaker = false,
  report,
}: UseAudioPlaybackOptions) {
  const cache = useContext(AssetReaderContext);
  useEffect(() => {
    if (!origin || !cache || !scene || muted) return;
    return startAudioPlaybackSession({
      cache,
      scene,
      assets,
      tracks,
      audioMix,
      origin,
      smallSpeaker,
      report,
    });
  }, [cache, scene, assets, tracks, audioMix, origin, muted, smallSpeaker, report]);
}
