import { createHash, randomUUID } from 'node:crypto';
import {
  withoutNarrationAudio,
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
import { evaluateProposalLocks } from '@linetest/core';
import type { PluginMedia } from '@linetest/plugin-sdk';
import { joinNarrationPcm, narrationPcm } from '../../../infra/media/wav.js';

export interface SilenceOptions {
  minSilenceSeconds?: number;
  thresholdDb?: number;
}

export type PcmAudio = ReturnType<typeof narrationPcm>;
export type SampleRange = { startFrame: number; endFrame: number };

export interface RoughCutResult {
  roughCutCommands?: ProposedCommand[];
  roughCutMedia?: { asset: AssetRecord; media: PluginMedia };
  roughCutWarning?: string;
}

export interface RoughCutInput {
  work: WorkDocument;
  clip: Clip;
  visible: TickRange;
  aligned: NarrationPayload;
  pcm: PcmAudio;
  durationFrames: number;
  cuts: readonly SampleRange[];
}

export function samplesToTicks(frame: number, sampleRate: number) {
  return Math.round((frame * TICKS_PER_SECOND) / sampleRate);
}

export function sampleRangeToTicks(
  { startFrame, endFrame }: SampleRange,
  sampleRate: number,
): TickRange {
  return {
    startTick: samplesToTicks(startFrame, sampleRate),
    endTick: samplesToTicks(endFrame, sampleRate),
  };
}

export function scanSilences(
  { samples, frames, sampleRate, blockAlign, channels }: PcmAudio,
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

/** 扫描带 RIFF 头的 16 位 PCM WAV，返回音频起点相对 Tick，区间末尾不含最后边界。 */
export function detectSilenceRanges(
  pcmBytes: Uint8Array,
  options: SilenceOptions = {},
): TickRange[] {
  const pcm = narrationPcm(Buffer.from(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength));
  return scanSilences(pcm, options).map((range) => sampleRangeToTicks(range, pcm.sampleRate));
}

export function takeCommands(
  clipId: string,
  label: string,
  payload: NarrationPayload,
): ProposedCommand[] {
  const id = randomUUID();
  return [
    { type: 'add_take', clipId, take: { id, label, payload } },
    { type: 'switch_take', clipId, takeId: id },
  ];
}

export function touchesLockedContent(work: WorkDocument, commands: ProposedCommand[]) {
  return (
    evaluateProposalLocks(work, {
      summary: '口播对齐或粗剪',
      commands,
      tunableParams: [],
      stagingScenePaths: [],
    }).length > 0
  );
}

function roughCutAudio(pcm: PcmAudio, durationFrames: number, cuts: readonly SampleRange[]) {
  const kept: PcmAudio[] = [];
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

function shiftAlignedWords(
  words: readonly NarrationWord[],
  cuts: readonly SampleRange[],
  sampleRate: number,
  durationTicks: number,
): NarrationWord[] | undefined {
  let cutIndex = 0;
  let removedFrames = 0;
  let previousEnd = 0;
  const shifted: NarrationWord[] = [];
  for (const word of words) {
    let cut = cuts[cutIndex];
    while (cut && samplesToTicks(cut.endFrame, sampleRate) <= word.startTick) {
      removedFrames += cut.endFrame - cut.startFrame;
      cut = cuts[++cutIndex];
    }
    const shift = samplesToTicks(removedFrames, sampleRate);
    // 样本边界换算为整数 Tick 时，先保住上一个词的末尾与音频总时长。
    const startTick = Math.max(previousEnd, word.startTick - shift);
    const endTick = Math.min(durationTicks, Math.max(startTick + 1, word.endTick - shift));
    if (startTick >= endTick) return undefined;
    shifted.push({ ...word, startTick, endTick });
    previousEnd = endTick;
  }
  return shifted;
}

function canTrimRoughCut(clip: Clip, visible: TickRange, durationTicks: number): boolean {
  return (
    durationTicks < visible.endTick - visible.startTick &&
    clip.cues.every((cue) => cue.atTick < durationTicks) &&
    clip.effects.every((effect) => effect.anchor || effect.range.endTick <= durationTicks) &&
    clip.takes.every(
      ({ payload }) =>
        payload.kind === 'media' ||
        (payload.kind === 'narration' && (payload.words.at(-1)?.endTick ?? 0) <= durationTicks),
    )
  );
}

/** 切除不与任何转写词相交的静音片段并生成独立去静音候选与粗剪音频。 */
export function planRoughCut(input: RoughCutInput): RoughCutResult {
  const { work, clip, visible, aligned, pcm, durationFrames, cuts } = input;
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
    licenseStatus: 'owned',
    audioSource: 'generated',
    location: { kind: 'archived', path: 'assets/generated/' + filename },
  };
  if (asset.kind !== 'audio') throw new Error('粗剪音频指纹与非音频素材冲突');
  const words = shiftAlignedWords(aligned.words, cuts, pcm.sampleRate, durationTicks);
  if (!words) return { roughCutWarning: '粗剪后有词无法保留完整时间范围' };
  const roughCutCommands = takeCommands(
    clip.id,
    '去静音口播',
    NarrationPayloadSchema.parse({
      ...withoutNarrationAudio(aligned),
      assetId: asset.id,
      words,
    }),
  );
  // 缩短出点前确认不会裁掉旧候选的词、节点和未挂靠特效。其他轨和后续片段不做连带压缩。
  if (canTrimRoughCut(clip, visible, durationTicks)) {
    roughCutCommands.push({
      type: 'trim_clip',
      clipId: clip.id,
      range: { ...visible, endTick: visible.startTick + durationTicks },
    });
  }
  const draft = existing ? work : { ...work, assets: [...work.assets, asset] };
  if (touchesLockedContent(draft, roughCutCommands))
    return { roughCutWarning: '粗剪会影响受定稿锁保护的内容' };
  return {
    roughCutCommands,
    roughCutMedia: { asset, media: { kind: 'audio', filename, bytes } },
  };
}
