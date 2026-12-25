import type { PreparedWorkScenes } from '@linetest/scene-runtime';
import {
  effectiveDuckGainDb,
  NARRATION_DUCKING,
  type AssetRecord,
  type WorkAudioMixConfig,
} from '@linetest/contracts';
import type { AssetCache } from '../../../shared/state';
import {
  AUDIO_MIX_SAMPLE_RATE,
  audioIntervals,
  gainAmplitude,
  resolveAudioMix,
  scheduleClip,
  type AudioClipTiming,
  type AudioTrackControls,
} from '../audio-schedule';

export interface AudioPlaybackSessionParams {
  cache: AssetCache;
  scene: PreparedWorkScenes;
  assets: readonly AssetRecord[];
  tracks: readonly AudioTrackControls[];
  audioMix: WorkAudioMixConfig | undefined;
  origin: { frame: number; at: number };
  /** 开启后以单声道 + 280 Hz–6.4 kHz 带通模拟手机小喇叭监听，仅影响本地试听。 */
  smallSpeaker?: boolean;
  report: (e: unknown) => void;
}

type AudioIntervalEntry = ReturnType<typeof audioIntervals>[number];
type ScheduledPlan = NonNullable<ReturnType<typeof scheduleClip>>;

interface DecodedAudioEntry {
  timing: AudioClipTiming;
  buffer: Promise<AudioBuffer | void>;
}

interface ClipNodeParams {
  audio: AudioContext;
  destination: AudioNode;
  buffer: AudioBuffer;
  timing: AudioClipTiming;
  plan: ScheduledPlan;
  head: number;
  active: Set<AudioBufferSourceNode>;
}

/** 构造手机小喇叭监听链：单声道折叠 + 280 Hz 高通 + 6.4 kHz 低通，暴露相位抵消与中频挤占。 */
function createMonitorOutput(audio: AudioContext, smallSpeaker: boolean): AudioNode {
  if (!smallSpeaker) return audio.destination;
  const mono = audio.createGain();
  mono.channelCount = 1;
  mono.channelCountMode = 'explicit';
  mono.channelInterpretation = 'speakers';
  const highpass = audio.createBiquadFilter();
  highpass.type = 'highpass';
  highpass.frequency.value = 280;
  const lowpass = audio.createBiquadFilter();
  lowpass.type = 'lowpass';
  lowpass.frequency.value = 6400;
  mono.connect(highpass);
  highpass.connect(lowpass);
  lowpass.connect(audio.destination);
  return mono;
}

function findEarliestDuckVoice(intervals: readonly AudioIntervalEntry[], start: number): number {
  // 保留仍影响底乐的整段人声，包括跳播前已结束、但可能参与合并的相邻短句。
  return intervals.reduce((earliest, { timing, endSeconds }) => {
    if (endSeconds <= start) return earliest;
    const window = timing.duckWindows?.find(
      (item) => item.endSeconds + NARRATION_DUCKING.releaseSeconds > start,
    );
    return Math.min(earliest, window?.startSeconds ?? Infinity);
  }, Infinity);
}

function buildGainLevels({
  audio,
  timing,
  plan,
  now,
  head,
}: {
  audio: AudioContext;
  timing: AudioClipTiming;
  plan: ScheduledPlan;
  now: number;
  head: number;
}): GainNode[] {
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
  return levels;
}

function connectAndStartClip({
  audio,
  destination,
  buffer,
  timing,
  plan,
  head,
  active,
}: ClipNodeParams) {
  const now = audio.currentTime;
  const source = audio.createBufferSource();
  source.buffer = buffer;
  if (plan.loop) {
    source.loop = true;
    source.loopStart = plan.loop.start;
    source.loopEnd = plan.loop.end;
  }
  const levels = buildGainLevels({ audio, timing, plan, now, head });
  const extraNodes: AudioNode[] = [...levels];
  // 轨道增益、每段淡变与闪避串联；线性振幅相乘才能保留彼此的包络形状。
  let output: AudioNode = source;
  for (const level of levels) {
    output.connect(level);
    output = level;
  }
  if (plan.pan && typeof audio.createStereoPanner === 'function') {
    const panner = audio.createStereoPanner();
    panner.pan.setValueAtTime(plan.pan.from, now + (plan.pan.start - head));
    if (plan.pan.to !== plan.pan.from) {
      panner.pan.linearRampToValueAtTime(plan.pan.to, now + (plan.pan.end - head));
    }
    output.connect(panner);
    output = panner;
    extraNodes.push(panner);
  }
  output.connect(destination);
  source.onended = () => {
    active.delete(source);
    source.disconnect();
    for (const node of extraNodes) node.disconnect();
  };
  active.add(source);
  source.start(now + (plan.start - head), plan.offset, plan.duration);
}

function resolveDuckedTimings(
  decoded: readonly DecodedAudioEntry[],
  earliestVoice: number,
  duckGainDb: number,
) {
  // 只有会被闪避的底乐等待人声解码，且保留播放头之前尚未释放的尾音。
  if (earliestVoice === Infinity) return undefined;
  return Promise.all(
    decoded.map(async (clip) =>
      clip.timing.voice ? { ...clip, decodedDuration: (await clip.buffer)?.duration ?? 0 } : clip,
    ),
  ).then((entries) => resolveAudioMix(entries, duckGainDb));
}

/** 启动一次 Web Audio 实时混音播放会话，返回同步断开输出并关闭 AudioContext 的清理函数。 */
export function startAudioPlaybackSession(params: AudioPlaybackSessionParams): () => void {
  const { cache, scene, assets, tracks, audioMix, origin, smallSpeaker = false, report } = params;
  const originSeconds = (origin.frame * scene.fps.denominator) / scene.fps.numerator;
  const position = () => originSeconds + (performance.now() - origin.at) / 1000;
  const active = new Set<AudioBufferSourceNode>();
  let closed = false;
  let context: AudioContext | undefined;

  const failed = (error: unknown) => {
    if (!closed) report(error);
  };

  async function play() {
    const start = position();
    const duckGainDb = effectiveDuckGainDb(audioMix);
    const intervals = audioIntervals(scene, assets, tracks, audioMix);
    const earliestVoice = findEarliestDuckVoice(intervals, start);
    const clips = intervals.filter(
      ({ timing, endSeconds }) =>
        endSeconds > start || (timing.voice && endSeconds > earliestVoice),
    );
    if (!clips.length) return;
    const audio = new AudioContext({ sampleRate: AUDIO_MIX_SAMPLE_RATE });
    context = audio;
    const destination = createMonitorOutput(audio, smallSpeaker);
    const decoded: DecodedAudioEntry[] = clips.map(({ timing, asset }) => ({
      timing,
      buffer: cache.get(asset).audio().catch(failed),
    }));
    await audio.resume();
    if (closed) return;
    const ducked = resolveDuckedTimings(decoded, earliestVoice, duckGainDb);
    await Promise.all(
      decoded.map((clip, index) =>
        (async () => {
          const buffer = await clip.buffer;
          if (!buffer || closed) return;
          const adjusted = ducked && clip.timing.duckWindows ? (await ducked)[index] : undefined;
          if (closed) return;
          const timing = adjusted?.timing ?? clip.timing;
          const head = position();
          const plan = scheduleClip(timing, head, buffer.duration);
          if (!plan) return;
          connectAndStartClip({ audio, destination, buffer, timing, plan, head, active });
        })().catch(failed),
      ),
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
}
