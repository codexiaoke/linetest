import { useContext, useEffect } from 'react';
import type { PreparedWorkScenes } from '@linetest/scene-runtime';
import type { AssetRecord } from '@linetest/contracts';
import { AssetReaderContext } from '../../shared/state';
import { audioIntervals, scheduleClip } from './audio-schedule';

/** 走带与声音共用同一起播时刻。异步读盘或恢复设备后追赶播放头，过期声音不会补播。 */
export function useAudioPlayback(
  scene: PreparedWorkScenes | null | undefined,
  assets: readonly AssetRecord[],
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
      const clips = audioIntervals(scene, assets).filter((c) => c.endSeconds > position());
      if (!clips.length) return;
      const audio = new AudioContext();
      context = audio;
      await audio.resume();
      if (closed) return;
      await Promise.all(
        clips
          .map(async (clip) => {
            const buffer = await cache.get(clip.asset).audio();
            if (closed) return;
            const head = position();
            const plan = scheduleClip(clip, head);
            if (!plan || plan.offset >= buffer.duration) return;
            const now = audio.currentTime;
            const source = audio.createBufferSource();
            source.buffer = buffer;
            const gain = audio.createGain(),
              duck = audio.createGain();
            for (const [node, points] of [
              [gain, plan.gains],
              [duck, plan.duck],
            ] as const) {
              for (const p of points) {
                const at = now + (p.time - head);
                if (p.ramp) node.gain.linearRampToValueAtTime(p.value, at);
                else node.gain.setValueAtTime(p.value, at);
              }
            }
            source.connect(gain).connect(duck).connect(audio.destination);
            source.onended = () => {
              active.delete(source);
              source.disconnect();
              gain.disconnect();
              duck.disconnect();
            };
            active.add(source);
            source.start(
              now + (plan.start - head),
              plan.offset,
              Math.min(plan.duration, buffer.duration - plan.offset),
            );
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
  }, [cache, scene, assets, origin, muted, report]);
}
