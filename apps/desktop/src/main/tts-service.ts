import type { ProposalBase } from './card-plans.js';
import { randomUUID } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import {
  EditProposalSchema,
  NarrationWordSchema,
  TICKS_PER_SECOND,
  type AnchorSpec,
  type AssetRecord,
  type Clip,
  type ModificationCard,
  type NarrationPayload,
  type NarrationRetimeStrategy,
  type PronunciationRule,
  type SpeechProfile,
  type Take,
  type NarrationWord,
  type WorkCommand,
  type WorkDocument,
  type ResolvedTimeline,
} from '@linetest/contracts';
import {
  planNarrationRetime,
  planVisualSyncToNarration,
  type BeatsNeedRealignDetail,
  type ClampedMainClip,
} from '@linetest/core';
import { workPath } from './acp-policy.js';
import { createFileAtomic, writeFileAtomic } from './atomic-fs.js';
import { BATCH_NARRATION_SENTENCE_TIMEOUT_MS } from './job-queue.js';
import type { WorkDomainPort } from './ports.js';
import { sha256 } from './scene-files.js';
import {
  applyPronunciation,
  prepareReadingText,
  redactSecretText,
  resolveSystemVoice,
  SpeechGatewayError,
  synthesizeWithSpeechGateway,
  type SpeechGatewayDependencies,
  type SpeechSynthesisResult,
} from './speech-gateway.js';
import { cleanNarrationWav, narrationPcm, joinNarrationPcm } from './wav.js';
import type { WorkEditor } from './work-editor.js';
import { isDraftNarrationAsset, pendingAudioPath } from './work-index-db.js';

/** 旧插件的合成器每次接收一句并返回完整 16 位 PCM WAV；支持可选取消信号以便超时或取消时立即终止。 */
export type TtsSynthesizer = (
  text: string,
  voice?: string,
  signal?: AbortSignal,
) => Promise<Uint8Array>;

/** 旁白合成也接受携带原生词时间的结果，并向下透传可选取消信号。 */
export type NarrationSynthesizer = (
  text: string,
  voice?: string,
  signal?: AbortSignal,
) => Promise<Uint8Array | SpeechSynthesisResult>;

/** 重配可指定本机配置档、读音和候选策略，排时由调用方规划后与配音一起提交。 */
export interface GenerateNarrationOptions {
  voice?: string | undefined;
  profileId?: string | undefined;
  profile?: SpeechProfile;
  speed?: number;
  keepPreviousTake?: boolean;
  pronunciationDict?: readonly PronunciationRule[];
  retimeCommands?: (clipId: string, newDurationTicks: number) => WorkCommand[];
  retimeStrategy?: NarrationRetimeStrategy;
  gateway?: SpeechGatewayDependencies;
  signal?: AbortSignal;
  /** 单句合成超时上限（毫秒）；超时后中止底层驱动调用并抛出 TimeoutError。 */
  sentenceTimeoutMs?: number;
  /** 每完成一个自然句后的回调，用于推进看门狗进度或心跳。 */
  onSentenceComplete?: () => void;
}

// 显式指定的音色和语速覆盖配置档默认值。索引只存指纹，不保存启动参数或凭据。
export function narrationSettingsHash(
  profile: SpeechProfile | undefined,
  overrides: { voiceOverrideHash?: string | undefined; speedOverride?: number | undefined },
) {
  return sha256(
    JSON.stringify([
      profile && { ...profile, name: undefined, voice: undefined, speed: undefined },
      overrides.voiceOverrideHash ?? sha256(profile?.voice ?? ''),
      profile?.driver === 'mcp_speech' ? undefined : (overrides.speedOverride ?? profile?.speed),
    ]),
  );
}

function generationBaseline(options: GenerateNarrationOptions, work: WorkDocument) {
  const overrides = {
    voiceOverrideHash: options.voice === undefined ? undefined : sha256(options.voice),
    speedOverride: options.speed,
  };
  return {
    profileId: options.profileId,
    ...overrides,
    settingsHash: narrationSettingsHash(options.profile, overrides),
    usesWorkDictionary: options.pronunciationDict === undefined,
    dictionaryHash: sha256(
      JSON.stringify(options.pronunciationDict ?? work.pronunciationDict ?? []),
    ),
  };
}

const defaultProfile: SpeechProfile = {
  id: 'system-say',
  name: '系统配音',
  driver: 'system_say',
  enabled: true,
};
const sentences = new Intl.Segmenter('zh', { granularity: 'sentence' });
const wordSegments = new Intl.Segmenter('zh', { granularity: 'word' });

function cacheKey(
  text: string,
  voice: string | undefined,
  profile?: SpeechProfile,
  speed?: number,
) {
  // 旧系统及插件缓存继续命中。配置指纹只用于文件名，缓存文件不存凭据。
  if (profile?.driver === 'mcp_speech')
    return sha256(JSON.stringify([text, voice, undefined, { ...profile, speed: undefined }]));
  return profile || speed !== undefined
    ? sha256(JSON.stringify([text, voice, speed, profile]))
    : sha256(text + '\0' + (voice ?? 'system-default'));
}

/** 先匹配原有词组的位置，再给新增文字分词。相同词按出现顺序领取旧 ID，保留跨片段锚点。 */
function tokenize(text: string, old: Map<string, string[]>) {
  const tokens: { text: string; id: string; weight: number; start: number; end: number }[] = [];
  const segments = [...wordSegments.segment(text)];
  const boundaries = new Set([...segments.map((segment) => segment.index), text.length]);
  for (let i = 0; i < segments.length; i++) {
    const part = segments[i];
    if (!part || !part.segment.trim()) continue;
    let token = part.segment;
    if (!old.has(token)) {
      // 历史词表可能把多个自然词记为一个短语，如“说明卡”。
      const phrase = [...old.keys()].find(
        (key) =>
          key.length > token.length &&
          text.startsWith(key, part.index) &&
          boundaries.has(part.index + key.length),
      );
      if (phrase) {
        token = phrase;
        while ((segments[i + 1]?.index ?? Infinity) < part.index + token.length) i++;
      }
    }
    const ids = old.get(token);
    const id = ids?.shift() ?? randomUUID();
    if (ids && !ids.length) old.delete(token);
    tokens.push({
      id,
      text: token,
      weight: part.isWordLike ? [...token].length : 2,
      start: part.index,
      end: part.index + token.length,
    });
  }
  return tokens;
}

type Reading = ReturnType<typeof applyPronunciation>;

/** 替换词内部按字符位置插值，原词两端对应到完整读音的两端。 */
function readingOffset(offset: number, substitutions: Reading['substitutions']) {
  let shift = 0;
  for (const { start, end, readingStart, readingEnd } of substitutions) {
    if (offset < start) break;
    if (offset < end)
      return readingStart + ((offset - start) / (end - start)) * (readingEnd - readingStart);
    shift = readingEnd - end;
  }
  return offset + shift;
}

/** 用服务返回的原文或朗读文本定位时间边界，缺少的标点与空格从邻近边界插值。 */
function nativeTiming(text: string, words: NarrationWord[], duration: number) {
  const points = [{ offset: 0, tick: 0 }];
  let offset = 0;
  let cursor = 0;
  for (const word of words) {
    const fragment = word.text.trim();
    const index = text.indexOf(fragment, offset);
    if (!fragment || index < 0 || word.startTick < cursor || word.endTick > duration + 1) return;
    offset = index + fragment.length;
    cursor = Math.min(word.endTick, duration);
    points.push(
      { offset: index, tick: Math.min(word.startTick, cursor) },
      { offset, tick: cursor },
    );
  }
  if (!words.length) return;
  points.push({ offset: text.length, tick: duration });
  return (position: number, end: boolean) => {
    const upper = points.findIndex((point) =>
      end ? point.offset >= position : point.offset > position,
    );
    const left = points[upper - 1];
    const right = points[upper];
    if (!left || !right) return right?.tick ?? duration;
    const ratio = (position - left.offset) / (right.offset - left.offset);
    return Math.round(left.tick + ratio * (right.tick - left.tick));
  };
}

function alignSentence(
  text: string,
  reading: Reading,
  native: NarrationWord[],
  start: number,
  end: number,
  old: Map<string, string[]>,
): NarrationWord[] {
  const tokens = tokenize(text, old);
  const duration = end - start;
  const available = duration - tokens.length;
  if (available < 0) throw new Error('配音样本过短，无法生成有序词时间');
  const readingTiming = nativeTiming(reading.readingText, native, duration);
  const timing = readingTiming
    ? (offset: number, end: boolean) =>
        readingTiming(readingOffset(offset, reading.substitutions), end)
    : nativeTiming(text, native, duration);
  const total = tokens.reduce((sum, token) => sum + token.weight, 0);
  let weight = 0;
  let cursor = start;
  return tokens.map((token, index) => {
    weight += token.weight;
    const limit = end - (tokens.length - index - 1);
    const startTick = timing
      ? Math.min(limit - 1, Math.max(cursor, start + timing(token.start, false)))
      : cursor;
    const endTick = timing
      ? Math.min(limit, Math.max(startTick + 1, start + timing(token.end, true)))
      : start + index + 1 + Math.round((available * weight) / total);
    cursor = endTick;
    return { id: token.id, text: token.text, startTick, endTick };
  });
}

/** 第三方词表必须按顺序对上本地文本和音频边界，侧车不保存供应商给的任意字符串或 ID。 */
function alignedWords(raw: readonly unknown[], text: string, reading: string, duration: number) {
  const words: NarrationWord[] = [];
  let readingCursor = 0;
  let textCursor = 0;
  let lastTick = 0;
  for (const value of raw) {
    const parsed = NarrationWordSchema.safeParse(value);
    if (!parsed.success) return [];
    const { startTick, endTick, text: supplied } = parsed.data;
    const fragment = supplied.trim();
    if (!fragment || startTick < lastTick || endTick > duration) return [];
    const inReading = readingCursor < 0 ? -1 : reading.indexOf(fragment, readingCursor);
    const inText = textCursor < 0 ? -1 : text.indexOf(fragment, textCursor);
    if (inReading < 0 && inText < 0) return [];
    readingCursor = inReading < 0 ? -1 : inReading + fragment.length;
    textCursor = inText < 0 ? -1 : inText + fragment.length;
    lastTick = endTick;
    words.push({ id: 'native-' + words.length, text: fragment, startTick, endTick });
  }
  return words;
}

function cachedWords(path: string, bytes: Buffer): unknown[] {
  if (!existsSync(path)) return [];
  try {
    const data = JSON.parse(readFileSync(path, 'utf8')) as { sha256?: string; words?: unknown[] };
    return data.sha256 === sha256(bytes) && Array.isArray(data.words) ? data.words : [];
  } catch {
    return [];
  }
}

function signalAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error && signal.reason.name === 'TimeoutError') {
    return signal.reason;
  }
  return new Error('语音合成已取消');
}

function formatSentenceTimeout(ms: number): string {
  return ms >= 1000 ? `${Math.max(1, Math.round(ms / 1000))} 秒` : `${ms} 毫秒`;
}

async function sentenceAudio(
  directory: string,
  key: string,
  text: string,
  reading: string,
  synthesize: () => Promise<Uint8Array | SpeechSynthesisResult>,
  signal?: AbortSignal,
) {
  if (signal?.aborted) throw signalAbortError(signal);
  const path = workPath(directory, '.linetest/tts-cache/' + key + '.wav');
  const timingPath = workPath(directory, '.linetest/tts-cache/' + key + '.words.json');
  const cached = existsSync(path) ? readFileSync(path) : undefined;
  const result = cached ?? (await synthesize());
  if (signal?.aborted) throw signalAbortError(signal);
  const { wav: bytes, durationTicks } = cleanNarrationWav(
    result instanceof Uint8Array ? result : result.wav,
  );
  const pcm = narrationPcm(bytes);
  const native = cached
    ? cachedWords(timingPath, cached)
    : result instanceof Uint8Array
      ? []
      : (result.words ?? []);
  const words = alignedWords(native, text, reading, durationTicks);
  // 写入缓存前再次核对取消/超时状态，确保失败或取消后绝不产生新的 WAV/词表缓存文件。
  if (signal?.aborted) throw signalAbortError(signal);
  // 先写词表，再发布 WAV 缓存；内容摘要可拒绝中断或重试留下的不匹配词表。
  if (!cached?.equals(bytes) || JSON.stringify(native) !== JSON.stringify(words)) {
    if ((cached && native.length) || words.length)
      writeFileAtomic(timingPath, JSON.stringify({ sha256: sha256(bytes), words }));
    if (!cached?.equals(bytes)) writeFileAtomic(path, bytes);
  }
  return { bytes, pcm, words };
}

async function assembleNarration(
  directory: string,
  displayText: string,
  original: NarrationPayload,
  options: GenerateNarrationOptions,
  injected?: NarrationSynthesizer,
) {
  const { profile, speed, pronunciationDict, signal, sentenceTimeoutMs, onSentenceComplete } =
    options;
  const display = prepareReadingText(displayText).normalize('NFC').trim().replace(/\s+/gu, ' ');
  if (!display) throw new Error('旁白文本为空');
  if (profile && !profile.enabled) throw new Error('语音配置已停用');

  const requested = options.voice ?? profile?.voice;
  const voice =
    !injected && !options.gateway?.saySynthesizer && (!profile || profile.driver === 'system_say')
      ? await resolveSystemVoice(requested)
      : requested;
  const synthesize = async (text: string, callSignal?: AbortSignal) => {
    if (injected) {
      if (callSignal?.aborted) throw signalAbortError(callSignal);
      let listener: ReturnType<typeof addAbortListener> | undefined;
      try {
        const response = Promise.resolve(
          callSignal ? injected(text, voice, callSignal) : injected(text, voice),
        );
        if (!callSignal) return await response;
        // 避免取消竞态胜出后，忽略信号的底层合成器迟到拒绝引发未捕获异常。
        response.catch(() => {});
        // 兼容旧扩展未消费 signal 的情况：取消或超时后立即退出等待，不再消费其返回值。
        const cancelled = new Promise<never>((_, reject) => {
          listener = addAbortListener(callSignal, () => reject(signalAbortError(callSignal)));
        });
        return await Promise.race([response, cancelled]);
      } catch (error) {
        if (!profile || callSignal?.aborted) throw error;
        // eslint-disable-next-line preserve-caught-error -- 扩展的底层异常可能包含已保存凭据。
        throw new Error(redactSecretText('语音合成失败，请检查合成器配置', profile));
      } finally {
        listener?.[Symbol.dispose]();
      }
    }
    return synthesizeWithSpeechGateway(
      {
        text,
        profile: profile ?? defaultProfile,
        ...(voice === undefined ? {} : { voice }),
        ...(speed === undefined ? {} : { speed }),
        ...(callSignal ? { signal: callSignal } : {}),
      },
      options.gateway,
    );
  };

  if (signal?.aborted) throw signalAbortError(signal);
  mkdirSync(workPath(directory, '.linetest/tts-cache'), { recursive: true });
  const parts = [];
  for (const sentence of sentences.segment(display)) {
    if (signal?.aborted) throw signalAbortError(signal);
    const text = sentence.segment.trim();
    const reading = applyPronunciation(text, pronunciationDict);
    const key = cacheKey(reading.readingText, voice, profile, speed ?? profile?.speed);

    let sentenceAbort: AbortController | undefined;
    let sentenceTimer: ReturnType<typeof setTimeout> | undefined;
    let callSignal = signal;
    if (
      sentenceTimeoutMs !== undefined &&
      Number.isFinite(sentenceTimeoutMs) &&
      sentenceTimeoutMs > 0
    ) {
      sentenceAbort = new AbortController();
      callSignal = signal ? AbortSignal.any([signal, sentenceAbort.signal]) : sentenceAbort.signal;
      sentenceTimer = setTimeout(() => {
        sentenceAbort?.abort(
          Object.assign(
            new SpeechGatewayError(
              `单句配音超时（超过 ${formatSentenceTimeout(sentenceTimeoutMs)}无响应）`,
            ),
            { name: 'TimeoutError' },
          ),
        );
      }, sentenceTimeoutMs);
    }

    try {
      const audio = await sentenceAudio(
        directory,
        key,
        text,
        reading.readingText,
        () => synthesize(reading.readingText, callSignal),
        callSignal,
      );
      if (callSignal?.aborted) throw signalAbortError(callSignal);
      parts.push({ ...audio, text, reading });
      onSentenceComplete?.();
    } finally {
      if (sentenceTimer !== undefined) clearTimeout(sentenceTimer);
    }
  }
  const first = parts[0];
  if (!first) throw new Error('旁白文本为空');
  const bytes = parts.length === 1 ? first.bytes : joinNarrationPcm(parts.map((p) => p.pcm));
  const old = new Map<string, string[]>();
  for (const word of original.words) {
    const key = prepareReadingText(word.text).normalize('NFC');
    const ids = old.get(key) ?? [];
    ids.push(word.id);
    old.set(key, ids);
  }
  let frames = 0;
  let durationTicks = 0;
  const words = parts.flatMap(({ pcm, text, reading, words: native }) => {
    const start = durationTicks;
    frames += pcm.frames;
    durationTicks = Math.round((frames * TICKS_PER_SECOND) / pcm.sampleRate);
    return alignSentence(text, reading, native, start, durationTicks, old);
  });
  return { bytes, durationTicks, words };
}

/** 宿主合成配音在作品内的归档前缀。 */
export const TTS_ASSET_PREFIX = 'assets/tts-';
const narrationAudioPath = (digest: string) => TTS_ASSET_PREFIX + digest.slice(0, 12) + '.wav';
const draftNarrationId = (batchId: string, digest: string) => `tts-draft-${batchId}-${digest}`;

function ensureNarrationArchive(
  directory: string,
  relative: string,
  bytes: Buffer,
  digest: string,
) {
  const path = workPath(directory, relative);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  // 历史作品或其它待审卡可能仍引用此文件。内容一致时复用，缺失时可原子重建。
  if (!stat) {
    createFileAtomic(path, bytes);
    return true;
  }
  if (!stat.isFile() || stat.nlink !== 1 || sha256(readFileSync(path)) !== digest)
    throw new Error('配音归档已被其他内容占用：' + relative);
  return false;
}

/** 待审录音只从受管暂存区读取，并核对与卡绑定的完整 WAV 指纹。 */
export function readNarrationDraft(directory: string, id: string) {
  const relative = isDraftNarrationAsset(id) && pendingAudioPath(id);
  if (!relative) throw new Error('旧版配音卡缺少源稿基线，请重新生成配音修改卡');
  const digest = id.slice(-64);
  const path = workPath(directory, relative);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.nlink !== 1) throw new Error('待审配音归档缺失或无效');
  const wav = readFileSync(path);
  if (sha256(wav) !== digest) throw new Error('待审配音已变化，请重新生成');
  const clean = cleanNarrationWav(wav);
  if (!wav.equals(clean.wav)) throw new Error('待审配音含附加数据，请重新生成');
  return { wav, digest, durationTicks: clean.durationTicks };
}

export function archiveNarrationDraft(directory: string, asset: AssetRecord) {
  const { wav, digest } = readNarrationDraft(directory, asset.id);
  if (asset.location.kind !== 'archived' || asset.location.path !== narrationAudioPath(digest))
    throw new Error('待审配音归档路径无效');
  return ensureNarrationArchive(directory, asset.location.path, wav, digest);
}

export function draftNarrationTargets(commands: readonly WorkCommand[]) {
  const targets = new Set(
    commands.flatMap((command) =>
      command.type === 'add_take' &&
      command.take.payload.kind === 'narration' &&
      isDraftNarrationAsset(command.take.payload.assetId ?? '')
        ? [command.clipId]
        : [],
    ),
  );
  return targets;
}

/** 原本由其他轨道词表驱动的片段、特效和动作，不能因新分词失去挂靠。 */
export function assertNarrationAnchorsPreserved(
  domain: WorkDomainPort,
  before: WorkDocument,
  after: WorkDocument,
  targets: ReadonlySet<string>,
) {
  const old = new Map(
    before.tracks.flatMap(({ id, clips }) =>
      clips.map((clip) => [clip.id, { trackId: id, clip }] as const),
    ),
  );
  const next = new Map(
    after.tracks.flatMap(({ clips }) => clips.map((clip) => [clip.id, clip] as const)),
  );
  const active = (clip: Clip | undefined) =>
    clip?.takes.find(({ id }) => id === clip.activeTakeId)?.payload;
  const oldInvalid = new Set(domain.resolve(before).unresolved.map(({ clipId }) => clipId));
  const newInvalid = new Set(domain.resolve(after).unresolved.map(({ clipId }) => clipId));
  const lost = new Set<string>();
  for (const { clip, trackId } of old.values()) {
    const check = (anchor: AnchorSpec | undefined, unresolved = false) => {
      if (!anchor || !targets.has(anchor.targetClipId)) return;
      const target = old.get(anchor.targetClipId);
      if (!target || target.trackId === trackId) return;
      const prior = active(target.clip);
      if (
        target.clip.cues.some(({ id }) => id === anchor.cueId) ||
        prior?.kind !== 'narration' ||
        !prior.words.some(({ id }) => id === anchor.cueId)
      )
        return;
      const replacement = next.get(anchor.targetClipId);
      const payload = active(replacement);
      if (
        unresolved ||
        (!replacement?.cues.some(({ id }) => id === anchor.cueId) &&
          (payload?.kind !== 'narration' || !payload.words.some(({ id }) => id === anchor.cueId)))
      )
        lost.add(`${clip.id}（词锚 ${anchor.cueId}）`);
    };
    if (!oldInvalid.has(clip.id)) check(clip.anchor, newInvalid.has(clip.id));
    for (const effect of clip.effects) check(effect.anchor);
    const payload = active(clip);
    if (payload?.kind === 'primitive_scene') {
      for (const { timing } of payload.actions) if ('anchor' in timing) check(timing.anchor);
    }
  }
  if (lost.size)
    throw new Error('配音将使跨轨词锚失效，请先重新挂靠或保留旧词：' + [...lost].join('、'));
}

function assertNarrationTrackClear(timeline: ResolvedTimeline, targets: ReadonlySet<string>) {
  const tracks = new Set(
    timeline.clips.filter(({ clipId }) => targets.has(clipId)).map(({ trackId }) => trackId),
  );
  for (const trackId of tracks) {
    const clips = timeline.clips
      .filter((clip) => clip.trackId === trackId)
      .sort((a, b) => a.range.startTick - b.range.startTick);
    let endTick = 0;
    for (const clip of clips) {
      if (clip.range.startTick < endTick)
        throw new Error('旁白排时会造成同轨片段重叠：' + clip.clipId);
      endTick = clip.range.endTick;
    }
  }
}

function applyNarration(
  domain: WorkDomainPort,
  work: WorkDocument,
  commands: readonly WorkCommand[],
  targets: Set<string>,
  options?: Parameters<WorkDomainPort['apply']>[2],
) {
  if (!targets.size) return domain.apply(work, commands, options);
  const next = commands.reduce((draft, command) => {
    if (command.type !== 'trim_clip' || !targets.has(command.clipId))
      return domain.apply(draft, [command], options);
    const start = domain.resolve(draft).clips.find(({ clipId }) => clipId === command.clipId)
      ?.range.startTick;
    if (start !== command.range.startTick && options?.source === 'agent')
      throw new Error('旁白入点已改变，请重新生成配音卡');
    const updated = domain.apply(draft, [command], options);
    if (start !== command.range.startTick) return updated;
    const find = (value: WorkDocument) =>
      value.tracks.flatMap(({ clips }) => clips).find(({ id }) => id === command.clipId);
    const clip = find(updated);
    const original = find(draft);
    // 只调整新音频的出点，旧候选的词表仍属于它各自完整的录音。
    if (clip && original)
      clip.takes = clip.takes.map((take) =>
        take.id === clip.activeTakeId
          ? take
          : (original.takes.find(({ id }) => id === take.id) ?? take),
      );
    return updated;
  }, work);
  assertNarrationTrackClear(domain.resolve(next), targets);
  return next;
}

/** 待审音频只随单卡投影进入作品，接受时和配音、排时一并进入同一条撤销记录。 */
export function withNarrationDrafts(domain: WorkDomainPort, directory: string): WorkDomainPort {
  function projectAudio(
    work: Parameters<WorkDomainPort['apply']>[0],
    commands: readonly WorkCommand[],
  ) {
    const assets = [...work.assets];
    const assetIds = new Map<string, string>();
    const mapped = commands.map((command) => {
      if (command.type !== 'add_take' || command.take.payload.kind !== 'narration') return command;
      const { assetId } = command.take.payload;
      if (
        !assetId ||
        !isDraftNarrationAsset(assetId) ||
        work.assets.some(({ id }) => id === assetId)
      )
        return command;
      let projectedId = assetIds.get(assetId);
      if (!projectedId) {
        const { digest, durationTicks } = readNarrationDraft(directory, assetId);
        const location = { kind: 'archived' as const, path: narrationAudioPath(digest) };
        const existing = assets.find((item) => item.sha256 === digest);
        // 等待审阅期间可能登记或撤销同指纹录音，按当前清单确定采用 ID。
        if (existing && existing.kind !== 'audio') throw new Error('配音指纹与非音频素材冲突');
        projectedId = existing?.id ?? assetId;
        if (!existing)
          assets.push({
            id: projectedId,
            kind: 'audio',
            sha256: digest,
            durationTicks,
            licenseStatus: 'owned',
            location,
          });
        assetIds.set(assetId, projectedId);
      }
      return projectedId === assetId
        ? command
        : {
            ...command,
            take: { ...command.take, payload: { ...command.take.payload, assetId: projectedId } },
          };
    });
    return {
      work: assets.length === work.assets.length ? work : { ...work, assets },
      commands: mapped,
    };
  }
  return {
    ...domain,
    apply(work, commands, options) {
      if (options?.source !== 'agent') {
        const switches = new Map(
          commands.flatMap((command) =>
            command.type === 'switch_take' ? [[command.clipId, command.takeId] as const] : [],
          ),
        );
        const targets = new Set(
          commands.flatMap((command) =>
            command.type === 'add_take' &&
            command.take.payload.kind === 'narration' &&
            switches.get(command.clipId) === command.take.id
              ? [command.clipId]
              : [],
          ),
        );
        return applyNarration(domain, work, commands, targets, options);
      }
      const targets = draftNarrationTargets(commands);
      const draft = projectAudio(work, commands);
      return applyNarration(domain, draft.work, draft.commands, targets, options);
    },
    propose(work, proposal) {
      const targets = draftNarrationTargets(proposal.commands);
      const draft = projectAudio(work, proposal.commands);
      const card = domain.propose(
        draft.work,
        EditProposalSchema.parse({ ...proposal, commands: draft.commands }),
      );
      if (card.status === 'pending' && targets.size)
        applyNarration(domain, draft.work, draft.commands, targets, { source: 'agent' });
      return { ...card, commands: proposal.commands };
    },
  };
}

function narrationArchive(editor: WorkEditor, bytes: Buffer, durationTicks: number) {
  const digest = sha256(bytes);
  const existing = editor.repo.work.assets.find((asset) => asset.sha256 === digest);
  if (existing && existing.kind !== 'audio') throw new Error('配音指纹与非音频素材冲突');
  const relative = narrationAudioPath(digest);
  const asset: AssetRecord = existing ?? {
    id: randomUUID(),
    kind: 'audio',
    sha256: digest,
    durationTicks,
    licenseStatus: 'owned',
    location: { kind: 'archived', path: relative },
  };
  const commands: WorkCommand[] = existing ? [] : [{ type: 'register_asset', asset }];
  const ensureArchive = () =>
    ensureNarrationArchive(editor.repo.directory, relative, bytes, digest);
  return {
    asset,
    commands,
    ensureArchive:
      !existing || (existing.location.kind === 'archived' && existing.location.path === relative)
        ? ensureArchive
        : undefined,
  };
}

/** 重配和补录共用候选切换，缩短新版本时保留旧版本完整词表。 */
export function narrationCommands(
  clip: Clip,
  replacement: Take,
  retime: WorkCommand[],
): WorkCommand[] {
  const clipId = clip.id;
  const keepPrevious = replacement.id !== clip.activeTakeId;
  const add: WorkCommand = { type: 'add_take', clipId, take: replacement };
  const adopt: WorkCommand = { type: 'switch_take', clipId, takeId: replacement.id };
  if (keepPrevious) return [add, adopt, ...retime];

  const temporary = { ...replacement, id: randomUUID() };
  // 排时裁切会改写候选的局部词表。先以新词锚执行排时，再完整放回旧候选。
  const commands: WorkCommand[] = [
    { type: 'add_take', clipId, take: temporary },
    { type: 'switch_take', clipId, takeId: temporary.id },
    ...clip.takes.map((take) => ({ type: 'remove_take' as const, clipId, takeId: take.id })),
    ...retime,
  ];
  for (const take of clip.takes) {
    commands.push(take.id === replacement.id ? add : { type: 'add_take', clipId, take });
  }
  commands.push(adopt, { type: 'remove_take', clipId, takeId: temporary.id });
  return commands;
}

function narrationTargets(work: WorkDocument) {
  return work.tracks
    .filter((track) => track.kind === 'voice')
    .flatMap((track) => track.clips)
    .flatMap((clip) => {
      const take = clip.takes.find((item) => item.id === clip.activeTakeId);
      return take?.payload.kind === 'narration' ? [{ clip, take, payload: take.payload }] : [];
    });
}

function narrationTarget(work: WorkDocument, clipId: string) {
  const target = narrationTargets(work).find(({ clip }) => clip.id === clipId);
  if (!target) throw new Error('请选择人声轨上的旁白片段：' + clipId);
  return target;
}

/** 先采用新词表再试排。最终按原有句序消除新词锚造成的额外碰撞。 */
export function retimeNarration(
  editor: WorkEditor,
  clip: Clip,
  replacement: Take,
  durationTicks: number,
  options: GenerateNarrationOptions,
  work = editor.repo.work,
): WorkCommand[] {
  if (options.retimeCommands && !options.retimeStrategy)
    return clip.range.endTick - clip.range.startTick === durationTicks
      ? []
      : options.retimeCommands(clip.id, durationTicks);
  const { domain } = editor;
  const before = domain.resolve(work).clips;
  const target = before.find(({ clipId }) => clipId === clip.id);
  if (!target || replacement.payload.kind !== 'narration')
    throw new Error('请选择人声轨上的旁白片段');
  const {
    trackId,
    range: { startTick, endTick },
  } = target;
  const following = before
    .filter(
      (entry) =>
        entry.trackId === trackId && entry.clipId !== clip.id && entry.range.startTick >= startTick,
    )
    .sort((a, b) => a.range.startTick - b.range.startTick);
  const candidate = {
    ...replacement,
    id: replacement.id === clip.activeTakeId ? randomUUID() : replacement.id,
    payload: { ...replacement.payload, assetId: undefined, sourceRange: undefined },
  };
  let draft = domain.apply(work, [{ type: 'add_take', clipId: clip.id, take: candidate }]);
  draft = domain.apply(draft, [{ type: 'switch_take', clipId: clip.id, takeId: candidate.id }]);
  const commands: WorkCommand[] = [];
  const positions = () =>
    new Map(domain.resolve(draft).clips.map(({ clipId, range }) => [clipId, range]));
  let resolved = positions();
  const add = (command: WorkCommand) => {
    draft = domain.apply(draft, [command]);
    resolved = positions();
    commands.push(command);
  };
  const move = (clipId: string, startTick: number) =>
    add({ type: 'move_clip', clipId, trackId, startTick });
  // 旧词锚可能把原本在后面的句子移到目标之前，先恢复其排时顺序。
  for (const { clipId } of following) {
    if ((resolved.get(clipId)?.startTick ?? startTick) < startTick) move(clipId, startTick);
  }
  const plan = planNarrationRetime(
    draft,
    clip.id,
    durationTicks,
    options.retimeStrategy ?? 'compress_gaps',
  );
  if (plan.blockedByLockedClipIds.length)
    throw new Error('旁白排时受定稿锁阻挡：' + plan.blockedByLockedClipIds.join('、'));
  const oldDuration = endTick - startTick;
  const trimTarget: WorkCommand | undefined =
    oldDuration === durationTicks
      ? undefined
      : {
          type: 'trim_clip',
          clipId: clip.id,
          range: { startTick, endTick: startTick + durationTicks },
        };
  // 缩短时先裁短目标再前移后续片段，变长时先顺延后续片段再延展目标，全过程同轨零瞬态重叠。
  if (trimTarget && durationTicks < oldDuration) add(trimTarget);
  for (const command of plan.commands) add(command);
  if (trimTarget && durationTicks > oldDuration) add(trimTarget);

  const starts = new Map<string, number>();
  let nextStart = startTick + durationTicks;
  for (const { clipId, range: oldRange } of following) {
    const range = resolved.get(clipId) ?? oldRange;
    const start = Math.max(range.startTick, nextStart);
    starts.set(clipId, start);
    nextStart = start + (range.endTick - range.startTick);
  }
  // 先调整锚点目标，跟随者最后使用新的绝对位置，防止一次位移被叠加。
  const anchors = new Map(
    draft.tracks.flatMap(({ clips }) =>
      clips.map(({ id, anchor }) => [id, anchor?.targetClipId] as const),
    ),
  );
  const placed = new Set<string>();
  function place(clipId: string) {
    if (placed.has(clipId)) return;
    placed.add(clipId);
    const anchor = anchors.get(clipId);
    if (anchor) place(anchor);
    const desired = starts.get(clipId);
    if (desired !== undefined && resolved.get(clipId)?.startTick !== desired) move(clipId, desired);
  }
  for (const id of starts.keys()) place(id);
  assertNarrationTrackClear(domain.resolve(draft), new Set([clip.id]));
  return commands;
}

/** 同一片段可含多句。音频按采样数拼接，候选和排时整批提交，旧位置参数仍可使用。 */
export async function generateNarration(
  editor: WorkEditor,
  clipId: string,
  requested?: string | GenerateNarrationOptions,
  injected?: NarrationSynthesizer,
  legacyOptions?: GenerateNarrationOptions,
) {
  const { work, directory } = editor.repo;
  const { clip, take, payload } = narrationTarget(work, clipId);
  if (clip.locks.locked) throw new Error('旁白已定稿，无法重新配音');
  const options =
    typeof requested === 'object'
      ? requested
      : { ...legacyOptions, voice: requested ?? legacyOptions?.voice };
  const { bytes, durationTicks, words } = await assembleNarration(
    directory,
    payload.text,
    payload,
    { ...options, pronunciationDict: options.pronunciationDict ?? work.pronunciationDict ?? [] },
    injected,
  );
  options.signal?.throwIfAborted();
  if (editor.repo.work !== work) throw new Error('配音期间作品已修改，请重试');

  const { asset, commands, ensureArchive } = narrationArchive(editor, bytes, durationTicks);
  if (
    options.keepPreviousTake ||
    clip.range.endTick - clip.range.startTick !== durationTicks ||
    asset.id !== payload.assetId ||
    (payload.sourceRange &&
      (payload.sourceRange.startTick > 0 || payload.sourceRange.endTick < durationTicks)) ||
    words.length !== payload.words.length ||
    !words.every((word, i) => {
      const old = payload.words[i];
      return (
        old &&
        word.id === old.id &&
        word.text === old.text &&
        word.startTick === old.startTick &&
        word.endTick === old.endTick
      );
    })
  ) {
    const replacement = {
      ...take,
      id: options.keepPreviousTake ? randomUUID() : take.id,
      payload: { ...payload, words, assetId: asset.id, sourceRange: undefined },
    };
    const retime = retimeNarration(editor, clip, replacement, durationTicks, options);
    commands.push(...narrationCommands(clip, replacement, retime));
  }
  editor.command(commands, ensureArchive);
}

type NarrationDraftOptions = GenerateNarrationOptions & {
  summary?: string | undefined;
  text?: string | undefined;
  takeLabel?: string | undefined;
  supersedesCardId?: string | undefined;
  base?: ProposalBase;
};

/** ACP 配音入口只将候选和排时打包成待审卡；定稿片段不会触发外部合成。 */
export async function synthesizeNarrationDraft(
  editor: WorkEditor,
  clipId: string,
  options: NarrationDraftOptions = {},
  injected?: NarrationSynthesizer,
): Promise<{
  card: ModificationCard;
  durationTicks: number;
  wordCount: number;
  audioAssetId?: string | undefined;
  range?: { startTick: number; endTick: number } | undefined;
  words?: NarrationPayload['words'] | undefined;
}> {
  if (options.supersedesCardId !== undefined) {
    editor.resolveOpenCard(options.supersedesCardId, 'supersede');
  }
  const { directory } = editor.repo;
  const base = options.base ?? editor.proposalBase({ supersedesCardId: options.supersedesCardId });
  const work = base.work;
  const { clip, take, payload } = narrationTarget(work, clipId);
  const text = options.text ?? payload.text;
  if (!prepareReadingText(text).trim()) throw new Error('旁白文本为空');
  const summary = redactSecretText(
    options.summary?.trim() || `为旁白「${clip.title || clip.id}」合成配音`,
    options.profile,
  );
  const nextTake: Take = {
    ...take,
    id: randomUUID(),
    label: options.takeLabel?.trim() || '配音候选',
    payload: { ...payload, text },
  };

  if (clip.locks.locked) {
    const card = editor.propose(
      EditProposalSchema.parse({ summary, commands: narrationCommands(clip, nextTake, []) }),
      { base, narrationClipIds: [clipId], supersedesCardId: options.supersedesCardId },
    );
    return {
      card,
      durationTicks: clip.range.endTick - clip.range.startTick,
      wordCount: payload.words.length,
    };
  }

  base.assertCanGenerate();
  const generation = generationBaseline(options, work);
  const { bytes, durationTicks, words } = await assembleNarration(
    directory,
    text,
    payload,
    { ...options, pronunciationDict: options.pronunciationDict ?? work.pronunciationDict ?? [] },
    injected,
  );
  options.signal?.throwIfAborted();
  if (editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
  if (editor.repo.work !== base.accepted) throw new Error('配音期间作品已修改，请重试');
  const digest = sha256(bytes);
  const assetId = draftNarrationId(randomUUID(), digest);
  nextTake.payload = { ...payload, text, words, assetId, sourceRange: undefined };
  const retime = retimeNarration(editor, clip, nextTake, durationTicks, options, work);
  const commands = narrationCommands(clip, nextTake, retime);
  const previewTake: Take = {
    ...nextTake,
    payload: { ...nextTake.payload, assetId: undefined },
  };
  const draft = applyNarration(
    editor.domain,
    work,
    narrationCommands(clip, previewTake, retime),
    new Set([clip.id]),
    { source: 'agent' },
  );
  const resolvedRange = editor.domain.resolve(draft).clips.find((item) => item.clipId === clip.id)
    ?.range ?? {
    startTick: clip.range.startTick,
    endTick: clip.range.startTick + durationTicks,
  };
  const proposal = EditProposalSchema.parse({
    summary,
    commands,
  });
  const card = editor.propose(proposal, {
    narrationClipIds: [clipId],
    generation,
    audioDrafts: new Map([[assetId, bytes]]),
    base,
    supersedesCardId: options.supersedesCardId,
  });
  const registered = work.assets.find(({ sha256 }) => sha256 === digest);
  return {
    card,
    durationTicks,
    wordCount: words.length,
    audioAssetId: registered?.id ?? assetId,
    range: resolvedRange,
    words,
  };
}

type BatchNarrationOptions = GenerateNarrationOptions & {
  clipIds?: string[] | undefined;
  summary?: string | undefined;
  syncVisualTrack?: boolean;
  /** 每完成一个片段时回传 0..1 进度，用于更新队列进度并重置看门狗。 */
  onProgress?: (fraction: number) => void;
  /** 单片段内多自然句合成完成时的心跳回调。 */
  onHeartbeat?: () => void;
  /** 导演返修时取代的旧待审卡（完整 ID 或 8 位短 ID）。 */
  supersedesCardId?: string | undefined;
  base?: ProposalBase;
};

/** 批量合成失败条目。 */
export interface BatchNarrationFailure {
  clipId: string;
  reason: string;
}

/**
 * 多句依时间轴顺序在同一草稿上排时，最终只提交一张包含声画及配音文件的修改卡。
 * 中途单句失败或单句超时时立即停止后续合成：
 * - 若已有已完成句子，照常为其执行排时/主画对齐并生成待审修改卡，同时返回失败句子、原因与剩余片段列表；
 * - 若外层任务被主动取消，或首句即失败（0 句完成），不创建修改卡并抛出明确错误。
 */
export async function batchSynthesizeNarrationDraft(
  editor: WorkEditor,
  input: BatchNarrationOptions,
  injected?: NarrationSynthesizer,
) {
  if (input.supersedesCardId !== undefined) {
    editor.resolveOpenCard(input.supersedesCardId, 'supersede');
  }
  const { directory } = editor.repo;
  const base = input.base ?? editor.proposalBase({ supersedesCardId: input.supersedesCardId });
  const work = base.work;
  const { domain } = editor;
  const sentenceTimeoutMs = input.sentenceTimeoutMs ?? BATCH_NARRATION_SENTENCE_TIMEOUT_MS;
  const options = {
    ...input,
    sentenceTimeoutMs,
    retimeStrategy: input.retimeStrategy ?? ('ripple' as const),
    pronunciationDict: input.pronunciationDict ?? work.pronunciationDict ?? [],
  };
  const locked = (clip: Clip) => clip.locks.locked || clip.locks.elementIds.length > 0;
  const hasText = (payload: NarrationPayload) => Boolean(prepareReadingText(payload.text).trim());
  let targets;
  if (input.clipIds) {
    targets = [...new Set(input.clipIds)].map((id) => {
      const target = narrationTarget(work, id);
      if (locked(target.clip)) throw new Error('旁白已定稿，无法重新配音：' + id);
      if (!hasText(target.payload)) throw new Error('旁白正文为空：' + id);
      return target;
    });
  } else {
    targets = narrationTargets(work).filter(
      ({ clip, payload }) => !locked(clip) && hasText(payload),
    );
    // 默认先补齐尚无音频的旁白；全都有录音时才对未定稿的有正文旁白统一重配。
    const unvoiced = targets.filter(({ payload }) => !payload.assetId);
    if (unvoiced.length) targets = unvoiced;
  }
  if (!targets.length) throw new Error('找不到可配音的未定稿旁白');
  const starts = new Map(
    domain.resolve(work).clips.map(({ clipId, range }) => [clipId, range.startTick]),
  );
  targets.sort(
    (a, b) =>
      (starts.get(a.clip.id) ?? a.clip.range.startTick) -
      (starts.get(b.clip.id) ?? b.clip.range.startTick),
  );

  let draft = work;
  const audioDrafts = new Map<string, Buffer>();
  const generation = generationBaseline(input, work);
  const batchId = randomUUID();
  const commands: WorkCommand[] = [];
  const durations = new Map<string, number>();
  const failedClips: BatchNarrationFailure[] = [];
  let stoppedAtIndex = -1;
  for (let index = 0; index < targets.length; index++) {
    const entry = targets[index];
    if (!entry) continue;
    const { clip: target } = entry;
    input.signal?.throwIfAborted();
    base.assertCanGenerate();
    const { clip, take, payload } = narrationTarget(draft, target.id);
    let assembled: Awaited<ReturnType<typeof assembleNarration>>;
    try {
      assembled = await assembleNarration(
        directory,
        payload.text,
        payload,
        {
          ...options,
          onSentenceComplete: () => {
            input.onHeartbeat?.();
          },
        },
        injected,
      );
    } catch (error) {
      // 主动取消或宿主关闭时中止整批操作，不产出半成品修改卡。
      if (input.signal?.aborted) throw input.signal.reason ?? error;
      const rawReason = error instanceof Error && error.message ? error.message : '语音合成失败';
      failedClips.push({
        clipId: clip.id,
        reason: redactSecretText(rawReason, input.profile),
      });
      stoppedAtIndex = index;
      break;
    }
    input.signal?.throwIfAborted();
    if (editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
    if (editor.repo.work !== base.accepted) throw new Error('配音期间作品已修改，请重试');
    const { bytes, durationTicks, words } = assembled;
    const digest = sha256(bytes);
    const replacement = {
      ...take,
      id: randomUUID(),
      label: '配音候选',
      // 规划只使用新词表和时长，整批校验成功后才写入待审文件。
      payload: { ...payload, words, assetId: undefined, sourceRange: undefined },
    };
    const retime = retimeNarration(editor, clip, replacement, durationTicks, options, draft);
    draft = applyNarration(
      domain,
      draft,
      narrationCommands(clip, replacement, retime),
      new Set([clip.id]),
      { source: 'agent' },
    );
    const assetId = draftNarrationId(batchId, digest);
    commands.push(
      ...narrationCommands(
        clip,
        {
          ...replacement,
          payload: { ...replacement.payload, assetId },
        },
        retime,
      ),
    );
    audioDrafts.set(assetId, bytes);
    durations.set(clip.id, durationTicks);
    input.onProgress?.(durations.size / targets.length);
  }
  const synthesizedClipIds = [...durations.keys()];
  const remainingClipIds =
    stoppedAtIndex >= 0 ? targets.slice(stoppedAtIndex + 1).map(({ clip }) => clip.id) : [];

  if (failedClips.length > 0 && synthesizedClipIds.length === 0) {
    const failureSummary = failedClips.map((item) => `${item.clipId}（${item.reason}）`).join('；');
    const remainingNote =
      remainingClipIds.length > 0
        ? `；已停止后续 ${remainingClipIds.length} 句（${remainingClipIds.join('、')}）`
        : '';
    throw new Error(
      `已完成 0 句，失败 ${failedClips.length} 句：${failureSummary}${remainingNote}`,
    );
  }

  let visualSynced = false;
  let clampedMainClips: ClampedMainClip[] = [];
  let beatsNeedRealign: string[] = [];
  let beatsNeedRealignDetails: BeatsNeedRealignDetail[] = [];
  let occlusionRelaxedMainClipIds: string[] = [];
  if (input.syncVisualTrack !== false) {
    // 仅在 ripple 策略下随旁白收缩收拢主画；compress_gaps 保持总长不变，只响应溢出延展。
    const sync = planVisualSyncToNarration(work, draft, synthesizedClipIds, {
      allowShrink: options.retimeStrategy === 'ripple',
    });
    if (sync.blockedByLockedClipIds.length)
      throw new Error(
        '主画同步受定稿锁阻挡，请先解锁片段：' + sync.blockedByLockedClipIds.join('、'),
      );
    commands.push(...sync.commands);
    draft = domain.apply(draft, sync.commands, { source: 'agent' });
    visualSynced = sync.commands.length > 0;
    clampedMainClips = sync.clampedMainClips;
    beatsNeedRealign = sync.beatsNeedRealign;
    beatsNeedRealignDetails = sync.beatsNeedRealignDetails;
    occlusionRelaxedMainClipIds = sync.occlusionRelaxedMainClipIds;
  }
  const defaultSummary =
    failedClips.length > 0
      ? `批量合成旁白配音（已完成 ${synthesizedClipIds.length}/${targets.length} 句）`
      : '批量合成旁白配音';
  const summary = redactSecretText(input.summary?.trim() || defaultSummary, input.profile);
  const proposal = EditProposalSchema.parse({ summary, commands });
  assertNarrationAnchorsPreserved(domain, work, draft, new Set(synthesizedClipIds));
  const card = editor.propose(proposal, {
    narrationClipIds: synthesizedClipIds,
    generation,
    audioDrafts,
    base,
    supersedesCardId: input.supersedesCardId,
  });

  const formatClipHeading = (title: string, clipId: string) => `「${title.trim() || clipId}」`;
  const workClipsById = new Map(
    work.tracks.flatMap(({ clips }) => clips.map((clip) => [clip.id, clip] as const)),
  );
  const trackKindById = new Map(draft.tracks.map(({ id, kind }) => [id, kind] as const));

  const messageParts: string[] = [];
  if (failedClips.length > 0) {
    const failureSummary = failedClips.map((item) => `${item.clipId}（${item.reason}）`).join('；');
    const remainingNote =
      remainingClipIds.length > 0
        ? `；已停止后续 ${remainingClipIds.length} 句（${remainingClipIds.join('、')}），可将未完成片段传入 clipIds 续配`
        : '';
    messageParts.push(
      `已完成 ${synthesizedClipIds.length} 句，失败 ${failedClips.length} 句：${failureSummary}${remainingNote}`,
    );
  }
  if (clampedMainClips.length > 0) {
    const clampedSummary = clampedMainClips
      .map(
        (item) =>
          `${formatClipHeading(item.title, item.clipId)}（未收拢 ${item.unappliedSeconds.toFixed(2)}s，${item.reason}，clipId ${item.clipId}）`,
      )
      .join('；');
    messageParts.push(
      `有 ${clampedMainClips.length} 个主画受最小时长安全边界钳位，未能收拢的时长已保留为镜头内尾部停顿并同步回退后续旁白以防整片错位：${clampedSummary}`,
    );
  }
  if (occlusionRelaxedMainClipIds.length > 0) {
    const relaxedSummary = occlusionRelaxedMainClipIds
      .map((clipId) => {
        const title = workClipsById.get(clipId)?.title ?? '';
        return `${formatClipHeading(title, clipId)}（clipId ${clipId}）`;
      })
      .join('、');
    messageParts.push(
      `以下 ${occlusionRelaxedMainClipIds.length} 个主画被原理模板完全遮挡，已按画面不可见放开动画时长限制以充分收拢镜头：${relaxedSummary}`,
    );
  }
  if (beatsNeedRealignDetails.length > 0) {
    const realignSummary = beatsNeedRealignDetails
      .map((detail) => {
        const kind = trackKindById.get(detail.trackId);
        const layerLabel = kind === 'overlay' ? '叠加层' : kind === 'main' ? '主画轨' : '画面轨';
        const metaParts = [
          ...(detail.templateId ? [detail.templateId] : []),
          `${layerLabel} ${detail.startSeconds.toFixed(2)}–${detail.endSeconds.toFixed(2)}s`,
          `clipId ${detail.clipId}`,
        ];
        return `${formatClipHeading(detail.title, detail.clipId)}（${metaParts.join('，')}）`;
      })
      .join('；');
    messageParts.push(
      `以下 ${beatsNeedRealignDetails.length} 个含 beats/stages 的模板或自定义画面时长已变化，建议采用后结合新词时间戳重算节拍（可用 propose_scene({ kind: "template", clipId }) 原位替换）：${realignSummary}`,
    );
  }
  const message = messageParts.length > 0 ? messageParts.join('\n') : undefined;
  const resolvedRanges = new Map(
    domain.resolve(draft).clips.map((item) => [item.clipId, item.range] as const),
  );
  const rangesByClip: Record<string, { startTick: number; endTick: number }> = {};
  const wordsByClip: Record<string, NarrationPayload['words']> = {};
  for (const id of synthesizedClipIds) {
    const resolvedRange = resolvedRanges.get(id);
    if (resolvedRange) rangesByClip[id] = resolvedRange;
    const clip = draft.tracks.flatMap((t) => t.clips).find((c) => c.id === id);
    const active = clip?.takes.find((t) => t.id === clip.activeTakeId)?.payload;
    if (active?.kind === 'narration') wordsByClip[id] = active.words;
  }

  return {
    card,
    synthesizedClipIds,
    durationByClip: Object.fromEntries(durations),
    ...(Object.keys(rangesByClip).length > 0 ? { rangesByClip } : {}),
    ...(Object.keys(wordsByClip).length > 0 ? { wordsByClip } : {}),
    visualSynced,
    ...(clampedMainClips.length > 0 ? { clampedMainClips } : {}),
    ...(beatsNeedRealign.length > 0 ? { beatsNeedRealign } : {}),
    ...(beatsNeedRealignDetails.length > 0 ? { beatsNeedRealignDetails } : {}),
    ...(occlusionRelaxedMainClipIds.length > 0 ? { occlusionRelaxedMainClipIds } : {}),
    ...(failedClips.length > 0 ? { failedClips } : {}),
    ...(remainingClipIds.length > 0 ? { remainingClipIds } : {}),
    ...(message !== undefined ? { message } : {}),
  };
}

/** 提案调用方也可使用与直接配音入口对应的名称。 */
export { synthesizeNarrationDraft as proposeNarration };
