import { useContext, useEffect } from 'react';
import type { PreparedWorkScenes } from '@linetest/scene-runtime';
import {
  effectiveDuckGainDb,
  NARRATION_DUCKING,
  type AssetRecord,
  type WorkAudioMixConfig,
} from '@linetest/contracts';
import { AssetReaderContext } from '../../shared/state';
import {
  AUDIO_MIX_SAMPLE_RATE,
  audioIntervals,
  gainAmplitude,
  resolveAudioMix,
  scheduleClip,
  type AudioTrackControls,
} from './audio-schedule';

/** 走带与声音共用同一起播时刻。异步读盘或恢复设备后追赶播放头，过期声音不会补播。 */
export function useAudioPlayback(
  scene: PreparedWorkScenes | null | undefined,
  assets: readonly AssetRecord[],
  tracks: readonly AudioTrackControls[],
  audioMix: WorkAudioMixConfig | undefined,
  origin: { frame: number; at: number } | null,
  muted: boolean,
  report: (e: unknown) => void,
) {
  const cache = useContext(AssetReaderContext);
  useEffect(() => {
    if (!origin || !cache || !scene || muted) return;
    const originSeconds = (origin.frame * scene.fps.denominator) / scene.fps.numerator;
    const position = () => originSeconds + (performance.now() - origin.at) / 1000;
    const active = new Set<AudioBufferSourceNode>();
    let closed = false;
    let context: AudioContext | undefined;
    function failed(e: unknown) {
      if (!closed) report(e);
    }
    async function play() {
      if (!scene || !cache) return;
      const start = position();
      const duckGainDb = effectiveDuckGainDb(audioMix);
      const intervals = audioIntervals(scene, assets, tracks, audioMix);
      // 保留仍影响底乐的整段人声，包括跳播前已结束、但可能参与合并的相邻短句。
      const earliestVoice = intervals.reduce((earliest, { timing, endSeconds }) => {
        if (endSeconds <= start) return earliest;
        const window = timing.duckWindows?.find(
          (window) => window.endSeconds + NARRATION_DUCKING.releaseSeconds > start,
        );
        return Math.min(earliest, window?.startSeconds ?? Infinity);
      }, Infinity);
      const clips = intervals.filter(
        ({ timing, endSeconds }) =>
          endSeconds > start || (timing.voice && endSeconds > earliestVoice),
      );
      if (!clips.length) return;
      const audio = new AudioContext({ sampleRate: AUDIO_MIX_SAMPLE_RATE });
      context = audio;
      const decoded = clips.map(({ timing, asset }) => ({
        timing,
        buffer: cache.get(asset).audio().catch(failed),
      }));
      await audio.resume();
      if (closed) return;
      // 只有会被闪避的底乐等待人声解码，且保留播放头之前尚未释放的尾音。
      const ducked =
        earliestVoice !== Infinity &&
        Promise.all(
          decoded.map(async (clip) =>
            clip.timing.voice
              ? { ...clip, decodedDuration: (await clip.buffer)?.duration ?? 0 }
              : clip,
          ),
        ).then((entries) => resolveAudioMix(entries, duckGainDb));
      await Promise.all(
        decoded
          .map(async (clip, index) => {
            const buffer = await clip.buffer;
            if (!buffer || closed) return;
            const adjusted = ducked && clip.timing.duckWindows ? (await ducked)[index] : undefined;
            if (closed) return;
            const timing = adjusted?.timing ?? clip.timing;
            const head = position();
            const plan = scheduleClip(timing, head, buffer.duration);
            if (!plan) return;
            const now = audio.currentTime;
            const source = audio.createBufferSource();
            source.buffer = buffer;
            if (plan.loop) {
              source.loop = true;
              source.loopStart = plan.loop.start;
              source.loopEnd = plan.loop.end;
            }
            const levels: GainNode[] = [];
            const trackGainDb = timing.trackGainDb ?? 0;
            if (trackGainDb !== 0) {
              const level = audio.createGain();
              level.gain.value = gainAmplitude(trackGainDb);
              levels.push(level);
            }
            for (const points of [...plan.gains, plan.duck]) {
              if (!points.length) continue;
              const level = audio.createGain();
              for (const { time, value, ramp } of points) {
                const at = now + (time - head);
                if (ramp) level.gain.linearRampToValueAtTime(value, at);
                else level.gain.setValueAtTime(value, at);
              }
              levels.push(level);
            }
            // 轨道增益、每段淡变与闪避串联；线性振幅相乘才能保留彼此的包络形状。
            let output: AudioNode = source;
            for (const level of levels) {
              output.connect(level);
              output = level;
            }
            output.connect(audio.destination);
            source.onended = () => {
              active.delete(source);
              source.disconnect();
              for (const level of levels) level.disconnect();
            };
            active.add(source);
            source.start(now + (plan.start - head), plan.offset, plan.duration);
          })
          .map((p) => p.catch(failed)),
      );
    }
    void play().catch(failed);
    // 暂停、跳帧和切换作品同步断开全部输出，再关闭设备；在途解码仍可供缓存复用。
    return () => {
      closed = true;
      for (const source of active) {
        source.disconnect();
        source.stop();
      }
      if (context && context.state !== 'closed') void context.close().catch(report);
    };
  }, [cache, scene, assets, tracks, audioMix, origin, muted, report]);
}
