import { createHash, randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import {
  NarrationPayloadSchema,
  TICKS_PER_SECOND,
  type AssetRecord,
  type Clip,
  type NarrationPayload,
  type NarrationWord,
  type ProposedCommand,
  type TickRange,
  type WorkDocument,
} from '@linetest/contracts';
import { evaluateProposalLocks, resolveTimeline } from '@linetest/core';
import type { PluginMedia, SpeechPlugin } from '@linetest/plugin-sdk';
import { VOICE_RECORDING_PLACEHOLDER } from './work-inserts.js';
import { readAssetBytes } from './asset-ingest.js';
import { joinNarrationPcm, narrationPcm } from './wav.js';

interface SilenceOptions {
  minSilenceSeconds?: number;
  thresholdDb?: number;
}

type Pcm = ReturnType<typeof narrationPcm>;
type SampleRange = { startFrame: number; endFrame: number };

function samplesToTicks(frame: number, sampleRate: number) {
  return Math.round((frame * TICKS_PER_SECOND) / sampleRate);
}

function scanSilences(
  { samples, frames, sampleRate, blockAlign, channels }: Pcm,
  { minSilenceSeconds = 0.8, thresholdDb = -38 }: SilenceOptions,
): SampleRange[] {
  if (!Number.isFinite(minSilenceSeconds) || minSilenceSeconds <= 0)
    throw new Error('最短静音时长必须大于 0 秒');
  if (!Number.isFinite(thresholdDb) || thresholdDb > 0)
    throw new Error('静音阈值必须是不大于 0 的 dBFS 数值');

  const windowFrames = Math.max(1, Math.round(sampleRate / 100));
  const minFrames = Math.ceil(minSilenceSeconds * sampleRate);
  const maxMeanSquare = 32768 ** 2 * 10 ** (thresholdDb / 10);
  const silences: SampleRange[] = [];
  let start: number | undefined;
  for (let from = 0; from < frames; from += windowFrames) {
    const to = Math.min(from + windowFrames, frames);
    let squareSum = 0;
    for (let offset = from * blockAlign; offset < to * blockAlign; offset += 2)
      squareSum += samples.readInt16LE(offset) ** 2;
    // 按声道样本计算 RMS；左右反相的声音也不会被相加抵消。
    if (squareSum <= maxMeanSquare * (to - from) * channels) {
      start ??= from;
    } else if (start !== undefined) {
      if (from - start >= minFrames) silences.push({ startFrame: start, endFrame: from });
      start = undefined;
    }
  }
  if (start !== undefined && frames - start >= minFrames)
    silences.push({ startFrame: start, endFrame: frames });
  return silences;
}

function sampleRangeToTicks({ startFrame, endFrame }: SampleRange, sampleRate: number): TickRange {
  return {
    startTick: samplesToTicks(startFrame, sampleRate),
    endTick: samplesToTicks(endFrame, sampleRate),
  };
}

/** 扫描带 RIFF 头的 16 位 PCM WAV，返回音频起点相对 Tick，区间末尾不含最后边界。 */
export function detectSilenceRanges(
  pcmBytes: Uint8Array,
  options: SilenceOptions = {},
): TickRange[] {
  const pcm = narrationPcm(Buffer.from(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength));
  return scanSilences(pcm, options).map((range) => sampleRangeToTicks(range, pcm.sampleRate));
}

interface AlignOptions {
  /** 仅对齐已有旁白，保留真实文案，不转换媒体轨或生成粗剪音频。 */
  narrationWordsOnly?: boolean;
  detectSilences?: boolean;
  minSilenceSeconds?: number;
  signal?: AbortSignal;
}

interface VoiceAlignment {
  commands: ProposedCommand[];
  silences: TickRange[];
  /** 粗剪独立于对齐提案，宿主将派生音频入库后即可用这些命令建卡。 */
  roughCutCommands?: ProposedCommand[];
  /** 派生音频与建议登记项；同指纹原件丢失时，宿主也可用这些字节恢复。 */
  roughCutMedia?: { asset: AssetRecord; media: PluginMedia };
  roughCutWarning?: string;
}

function takeCommands(clipId: string, label: string, payload: NarrationPayload): ProposedCommand[] {
  const id = randomUUID();
  return [
    { type: 'add_take', clipId, take: { id, label, payload } },
    { type: 'switch_take', clipId, takeId: id },
  ];
}

function alignedPayload(
  clip: Clip,
  original: NarrationPayload,
  words: NarrationWord[],
  duration: number,
): NarrationPayload {
  const previousByText = new Map<string, string[]>();
  for (const word of original.words.toReversed()) {
    const previous = previousByText.get(word.text.trim()) ?? [];
    previous.push(word.id);
    previousByText.set(word.text.trim(), previous);
  }
  const usedIds = new Set([...original.words.map((w) => w.id), ...clip.cues.map((cue) => cue.id)]);
  const aligned = words.flatMap((word) => {
    const text = word.text.trim();
    if (!text || word.startTick >= duration) return [];
    // 同词按出现顺序复用旧锚点；新词不能占用已不匹配的旧 ID。
    const existing = previousByText.get(text)?.pop();
    const id = existing ?? (usedIds.has(word.id) ? randomUUID() : word.id);
    usedIds.add(id);
    return [{ ...word, id, text, endTick: Math.min(word.endTick, duration) }];
  });
  if (!aligned.length) throw new Error('语音对齐未识别到片段范围内的词');
  const text = aligned
    .map((word) => word.text)
    .join(' ')
    .replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})| (?=[，。！？、；：,.!?;:])/gu, '');
  return NarrationPayloadSchema.parse({ ...original, words: aligned, text });
}

function roughCutAudio(pcm: Pcm, durationFrames: number, cuts: readonly SampleRange[]) {
  const kept: Pcm[] = [];
  let start = 0;
  for (const range of [...cuts, { startFrame: durationFrames, endFrame: durationFrames }]) {
    if (range.startFrame > start) {
      kept.push({
        ...pcm,
        samples: pcm.samples.subarray(start * pcm.blockAlign, range.startFrame * pcm.blockAlign),
      });
    }
    start = range.endFrame;
  }
  return joinNarrationPcm(kept);
}

function planRoughCut(
  work: WorkDocument,
  clip: Clip,
  visible: TickRange,
  aligned: NarrationPayload,
  audioAsset: AssetRecord,
  pcm: Pcm,
  durationFrames: number,
  cuts: readonly SampleRange[],
): Pick<VoiceAlignment, 'roughCutMedia' | 'roughCutCommands' | 'roughCutWarning'> {
  const bytes = roughCutAudio(pcm, durationFrames, cuts);
  const durationTicks = narrationPcm(bytes).durationTicks;
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const existing = work.assets.find((asset) => asset.sha256 === sha256);
  const filename = `asr-${sha256}.wav`;
  const asset: AssetRecord = existing ?? {
    id: randomUUID(),
    kind: 'audio',
    durationTicks,
    sha256,
    licenseStatus: audioAsset.licenseStatus,
    location: { kind: 'archived', path: 'assets/generated/' + filename },
  };
  if (asset.kind !== 'audio') throw new Error('粗剪音频指纹与非音频素材冲突');
  let cutIndex = 0;
  let removedFrames = 0;
  let previousEnd = 0;
  const words: NarrationWord[] = [];
  for (const word of aligned.words) {
    let cut = cuts[cutIndex];
    while (cut && samplesToTicks(cut.endFrame, pcm.sampleRate) <= word.startTick) {
      removedFrames += cut.endFrame - cut.startFrame;
      cut = cuts[++cutIndex];
    }
    const shift = samplesToTicks(removedFrames, pcm.sampleRate);
    // 样本边界换算为整数 Tick 时，先保住上一个词的末尾与音频总时长。
    const startTick = Math.max(previousEnd, word.startTick - shift);
    const endTick = Math.min(durationTicks, Math.max(startTick + 1, word.endTick - shift));
    if (startTick >= endTick) return { roughCutWarning: '粗剪后有词无法保留完整时间范围' };
    words.push({ ...word, startTick, endTick });
    previousEnd = endTick;
  }
  const roughCutCommands = takeCommands(
    clip.id,
    '去静音口播',
    NarrationPayloadSchema.parse({ ...aligned, assetId: asset.id, sourceRange: undefined, words }),
  );
  const visibleDuration = visible.endTick - visible.startTick;
  // 缩短出点前确认不会裁掉旧候选的词、节点和未挂靠特效。其他轨和后续片段不做连带压缩。
  const canTrim =
    durationTicks < visibleDuration &&
    clip.cues.every((cue) => cue.atTick < durationTicks) &&
    clip.effects.every((effect) => effect.anchor || effect.range.endTick <= durationTicks) &&
    clip.takes.every(
      ({ payload }) =>
        payload.kind === 'media' ||
        (payload.kind === 'narration' && (payload.words.at(-1)?.endTick ?? 0) <= durationTicks),
    );
  if (canTrim)
    roughCutCommands.push({
      type: 'trim_clip',
      clipId: clip.id,
      range: { ...visible, endTick: visible.startTick + durationTicks },
    });
  const draft = existing ? work : { ...work, assets: [...work.assets, asset] };
  if (touchesLockedContent(draft, roughCutCommands))
    return { roughCutWarning: '粗剪会影响受定稿锁保护的内容' };
  return {
    roughCutCommands,
    roughCutMedia: { asset, media: { kind: 'audio', filename, bytes } },
  };
}

function touchesLockedContent(work: WorkDocument, commands: ProposedCommand[]) {
  return (
    evaluateProposalLocks(work, {
      summary: '口播对齐或粗剪',
      commands,
      tunableParams: [],
      stagingScenePaths: [],
    }).length > 0
  );
}

/** 已配音旁白与导入音频都使用已登记录音生成待审命令，原件与采用态由宿主保留。 */
export async function alignVoiceClipWithAsr(
  work: WorkDocument,
  directory: string,
  clipId: string,
  aligner: SpeechPlugin['align'],
  options: AlignOptions = {},
): Promise<VoiceAlignment> {
  const signal = options.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  const track = work.tracks.find(({ clips }) => clips.some(({ id }) => id === clipId));
  const clip = track?.clips.find(({ id }) => id === clipId);
  if (!track || !clip) throw new Error('找不到待对齐的音频片段');
  if (clip.locks.locked || clip.locks.elementIds.length > 0)
    throw new Error('片段受定稿锁保护，无法对齐或粗剪');
  const payload = clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
  if (options.narrationWordsOnly && (payload?.kind !== 'narration' || track.kind !== 'voice'))
    throw new Error('请选择人声轨上的旁白片段');
  const narration =
    payload?.kind === 'narration' && track.kind === 'voice'
      ? payload
      : payload?.kind === 'media' && payload.stream === 'audio'
        ? { kind: 'narration' as const, assetId: payload.assetId, text: '', words: [] }
        : undefined;
  if (!narration?.assetId) throw new Error('片段未关联录音素材');
  const asset = work.assets.find((item) => item.id === narration.assetId);
  if (!asset || asset.kind !== 'audio') throw new Error('找不到已登记的旁白音频');
  const timeline = resolveTimeline(work);
  const visible = timeline.clips.find((item) => item.clipId === clipId)?.range;
  if (!visible || timeline.unresolved.some((item) => item.clipId === clipId))
    throw new Error('音频片段的时间挂靠无效');
  // 对齐器接收整份原件。旁白有显式取段时，只有已知覆盖整份录音才可发送。
  if (
    payload?.kind === 'narration' &&
    payload.sourceRange &&
    (payload.sourceRange.startTick !== 0 ||
      payload.sourceRange.endTick < (asset.durationTicks ?? Infinity))
  )
    throw new Error('局部取段的旁白无法按整份录音识别');
  if (
    payload?.kind === 'media' &&
    ((payload.sourceRange &&
      (payload.sourceRange.startTick !== 0 ||
        payload.sourceRange.endTick < visible.endTick - visible.startTick)) ||
      (payload.playback &&
        (payload.playback.mode !== 'play' ||
          payload.playback.speed !== 1 ||
          payload.playback.reverse ||
          payload.playback.loop)))
  )
    throw new Error('请使用从录音起点原速播放的音频片段进行识别');
  if (
    track.kind !== 'voice' &&
    work.transitions.some(
      ({ fromClipId, toClipId }) => fromClipId === clipId || toClipId === clipId,
    )
  )
    throw new Error('请先移除音频片段的转场，再识别为旁白');
  const placement: ProposedCommand[] = [];
  if (track.kind !== 'voice') {
    // 将原音频转为人声轨片段，保留原候选和片段身份，避免叠播或丢失锚点、批注。
    const voice = work.tracks.find(
      (track) =>
        track.kind === 'voice' &&
        !timeline.clips.some(
          ({ trackId, range }) =>
            trackId === track.id &&
            range.startTick < visible.endTick &&
            visible.startTick < range.endTick,
        ),
    );
    const trackId = voice?.id ?? randomUUID();
    if (!voice)
      placement.push({ type: 'add_track', track: { id: trackId, kind: 'voice', title: '旁白' } });
    placement.push({ type: 'move_clip', clipId, trackId, startTick: visible.startTick });
  }
  const { bytes, mimeType } = await readAssetBytes(directory, asset, signal);
  if (!mimeType.startsWith('audio/')) throw new Error('旁白素材文件不是音频');
  if (!bytes.length) throw new Error('旁白音频文件为空');
  const pcm =
    mimeType === 'audio/wav' && options.detectSilences !== false ? narrationPcm(bytes) : undefined;
  const duration = Math.min(
    visible.endTick - visible.startTick,
    pcm?.durationTicks ?? asset.durationTicks ?? Infinity,
  );
  const words = await aligner(
    { kind: 'audio', filename: basename(asset.location.path), bytes },
    signal,
  );
  signal.throwIfAborted();
  const aligned = alignedPayload(clip, narration, words, duration);
  if (
    options.narrationWordsOnly &&
    narration.text.trim() &&
    narration.text !== VOICE_RECORDING_PLACEHOLDER
  )
    aligned.text = narration.text;
  const commands = [...placement, ...takeCommands(clipId, '口播转写', aligned)];
  if (touchesLockedContent(work, commands)) throw new Error('语音对齐会影响定稿锁保护的内容');
  if (!pcm) return { commands, silences: [] };

  const durationFrames = Math.min(
    pcm.frames,
    Math.round((duration * pcm.sampleRate) / TICKS_PER_SECOND),
  );
  const minSilenceSeconds = options.minSilenceSeconds ?? 0.8;
  const ranges = scanSilences({ ...pcm, frames: durationFrames }, { minSilenceSeconds });
  const silences = ranges.map((range) => sampleRangeToTicks(range, pcm.sampleRate));
  if (options.narrationWordsOnly) return { commands, silences };
  // 排除与转写词相交的长停顿，宁可保留低声发音，也不裁掉词的一部分。
  const cuts = ranges.filter((range) => {
    const { startTick, endTick } = sampleRangeToTicks(range, pcm.sampleRate);
    return aligned.words.every((word) => word.endTick <= startTick || word.startTick >= endTick);
  });
  const roughCut = cuts.length
    ? planRoughCut(work, clip, visible, aligned, asset, pcm, durationFrames, cuts)
    : {};
  if (roughCut.roughCutCommands) {
    roughCut.roughCutCommands = [...placement, ...roughCut.roughCutCommands];
  }
  return { commands, silences, ...roughCut };
}
