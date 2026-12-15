import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import {
  NarrationPayloadSchema,
  TICKS_PER_SECOND,
  type AssetRecord,
  type Clip,
  type MediaPayload,
  type NarrationPayload,
  type NarrationWord,
  type ProposedCommand,
  type ResolvedTimeline,
  type Take,
  type TickRange,
  type Track,
  type WorkDocument,
} from '@linetest/contracts';
import { resolveTimeline } from '@linetest/core';
import type { SpeechPlugin } from '@linetest/plugin-sdk';
import { readAssetBytes } from '../../media/index.js';
import { narrationPcm } from '../../../infra/media/wav.js';
import {
  detectSilenceRanges,
  planRoughCut,
  sampleRangeToTicks,
  scanSilences,
  takeCommands,
  touchesLockedContent,
  type PcmAudio,
  type RoughCutResult,
} from './asr-silence-roughcut.js';

export { detectSilenceRanges };

/** 未填写口播文案时写入的默认占位文本，对齐后会替换为识别结果。 */
export const VOICE_RECORDING_PLACEHOLDER = '自录口播';

/** 口播词级对齐与静音粗剪输入参数。 */
export interface AlignVoiceClipOptions {
  work: WorkDocument;
  directory: string;
  clipId: string;
  aligner: SpeechPlugin['align'];
  /** 仅对齐已有旁白，保留真实文案，不转换媒体轨或生成粗剪音频。 */
  narrationWordsOnly?: boolean | undefined;
  detectSilences?: boolean | undefined;
  minSilenceSeconds?: number | undefined;
  signal?: AbortSignal | undefined;
}

interface VoiceAlignment extends RoughCutResult {
  commands: ProposedCommand[];
  silences: TickRange[];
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

function resolveNarrationFromTake(
  track: Track,
  payload: Take['payload'] | undefined,
  narrationWordsOnly: boolean | undefined,
): NarrationPayload {
  if (narrationWordsOnly && (payload?.kind !== 'narration' || track.kind !== 'voice'))
    throw new Error('请选择人声轨上的旁白片段');
  const narration =
    payload?.kind === 'narration' && track.kind === 'voice'
      ? payload
      : payload?.kind === 'media' && payload.stream === 'audio'
        ? { kind: 'narration' as const, assetId: payload.assetId, text: '', words: [] }
        : undefined;
  if (!narration?.assetId) throw new Error('片段未关联录音素材');
  return narration;
}

function assertFullLengthMediaPlayback(payload: MediaPayload, visible: TickRange): void {
  const clippedSource =
    payload.sourceRange &&
    (payload.sourceRange.startTick !== 0 ||
      payload.sourceRange.endTick < visible.endTick - visible.startTick);
  const alteredPlayback =
    payload.playback &&
    (payload.playback.mode !== 'play' ||
      payload.playback.speed !== 1 ||
      payload.playback.reverse ||
      payload.playback.loop);
  if (clippedSource || alteredPlayback) {
    throw new Error('请使用从录音起点原速播放的音频片段进行识别');
  }
}

function assertWholeRecordingPayload(
  payload: Take['payload'] | undefined,
  asset: AssetRecord,
  visible: TickRange,
): void {
  // 对齐器接收整份原件。旁白有显式取段时，只有已知覆盖整份录音才可发送。
  if (payload?.kind === 'narration' && payload.sourceRange) {
    const partial =
      payload.sourceRange.startTick !== 0 ||
      payload.sourceRange.endTick < (asset.durationTicks ?? Infinity);
    if (partial) throw new Error('局部取段的旁白无法按整份录音识别');
  }
  if (payload?.kind === 'media') assertFullLengthMediaPlayback(payload, visible);
}

function resolveAlignmentTarget(
  work: WorkDocument,
  clipId: string,
  narrationWordsOnly: boolean | undefined,
) {
  const track = work.tracks.find(({ clips }) => clips.some(({ id }) => id === clipId));
  const clip = track?.clips.find(({ id }) => id === clipId);
  if (!track || !clip) throw new Error('找不到待对齐的音频片段');
  if (clip.locks.locked || clip.locks.elementIds.length > 0)
    throw new Error('片段受定稿锁保护，无法对齐或粗剪');
  const payload = clip.takes.find((take) => take.id === clip.activeTakeId)?.payload;
  const narration = resolveNarrationFromTake(track, payload, narrationWordsOnly);
  const asset = work.assets.find((item) => item.id === narration.assetId);
  if (!asset || asset.kind !== 'audio') throw new Error('找不到已登记的旁白音频');
  const timeline = resolveTimeline(work);
  const visible = timeline.clips.find((item) => item.clipId === clipId)?.range;
  if (!visible || timeline.unresolved.some((item) => item.clipId === clipId))
    throw new Error('音频片段的时间挂靠无效');
  assertWholeRecordingPayload(payload, asset, visible);
  const hasTransition = work.transitions.some(
    ({ fromClipId, toClipId }) => fromClipId === clipId || toClipId === clipId,
  );
  if (track.kind !== 'voice' && hasTransition)
    throw new Error('请先移除音频片段的转场，再识别为旁白');
  return { track, clip, narration, asset, timeline, visible };
}

function voiceTrackPlacement(
  work: WorkDocument,
  timeline: ResolvedTimeline,
  track: Track,
  target: { clipId: string; visible: TickRange },
): ProposedCommand[] {
  if (track.kind === 'voice') return [];
  const { clipId, visible } = target;
  // 将原音频转为人声轨片段，保留原候选和片段身份，避免叠播或丢失锚点、批注。
  const voice = work.tracks.find(
    (entry) =>
      entry.kind === 'voice' &&
      !timeline.clips.some(
        ({ trackId, range }) =>
          trackId === entry.id &&
          range.startTick < visible.endTick &&
          visible.startTick < range.endTick,
      ),
  );
  const trackId = voice?.id ?? randomUUID();
  const commands: ProposedCommand[] = [];
  if (!voice)
    commands.push({ type: 'add_track', track: { id: trackId, kind: 'voice', title: '旁白' } });
  commands.push({ type: 'move_clip', clipId, trackId, startTick: visible.startTick });
  return commands;
}

function evaluateSilencesAndRoughCut(context: {
  work: WorkDocument;
  clip: Clip;
  visible: TickRange;
  aligned: NarrationPayload;
  pcm: PcmAudio;
  duration: number;
  placement: ProposedCommand[];
  narrationWordsOnly?: boolean | undefined;
  minSilenceSeconds?: number | undefined;
}): { silences: TickRange[] } & RoughCutResult {
  const { work, clip, visible, aligned, pcm, duration, placement } = context;
  const durationFrames = Math.min(
    pcm.frames,
    Math.round((duration * pcm.sampleRate) / TICKS_PER_SECOND),
  );
  const ranges = scanSilences(
    { ...pcm, frames: durationFrames },
    { minSilenceSeconds: context.minSilenceSeconds ?? 0.8 },
  );
  const silences = ranges.map((range) => sampleRangeToTicks(range, pcm.sampleRate));
  if (context.narrationWordsOnly) return { silences };
  // 排除与转写词相交的长停顿，宁可保留低声发音，也不裁掉词的一部分。
  const cuts = ranges.filter((range) => {
    const { startTick, endTick } = sampleRangeToTicks(range, pcm.sampleRate);
    return aligned.words.every((word) => word.endTick <= startTick || word.startTick >= endTick);
  });
  const roughCut = cuts.length
    ? planRoughCut({ work, clip, visible, aligned, pcm, durationFrames, cuts })
    : {};
  if (roughCut.roughCutCommands) {
    roughCut.roughCutCommands = [...placement, ...roughCut.roughCutCommands];
  }
  return { silences, ...roughCut };
}

/** 已配音旁白与导入音频都使用已登记录音生成待审命令，原件与采用态由宿主保留。 */
export async function alignVoiceClipWithAsr(input: AlignVoiceClipOptions): Promise<VoiceAlignment> {
  const { work, directory, clipId, aligner, narrationWordsOnly, detectSilences } = input;
  const signal = input.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  const { track, clip, narration, asset, timeline, visible } = resolveAlignmentTarget(
    work,
    clipId,
    narrationWordsOnly,
  );
  const placement = voiceTrackPlacement(work, timeline, track, { clipId, visible });
  const { bytes, mimeType } = await readAssetBytes(directory, asset, signal);
  if (!mimeType.startsWith('audio/')) throw new Error('旁白素材文件不是音频');
  if (!bytes.length) throw new Error('旁白音频文件为空');
  const pcm =
    mimeType === 'audio/wav' && detectSilences !== false ? narrationPcm(bytes) : undefined;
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
  const keepExistingText =
    narrationWordsOnly && narration.text.trim() && narration.text !== VOICE_RECORDING_PLACEHOLDER;
  if (keepExistingText) aligned.text = narration.text;
  const commands = [...placement, ...takeCommands(clipId, '口播转写', aligned)];
  if (touchesLockedContent(work, commands)) throw new Error('语音对齐会影响定稿锁保护的内容');
  if (!pcm) return { commands, silences: [] };
  const analysis = evaluateSilencesAndRoughCut({
    work,
    clip,
    visible,
    aligned,
    pcm,
    duration,
    placement,
    narrationWordsOnly,
    minSilenceSeconds: input.minSilenceSeconds,
  });
  return { commands, ...analysis };
}
