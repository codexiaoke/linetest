import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import {
  NarrationWordSchema,
  type AssetRecord,
  type ModificationCard,
  type NarrationRetimeStrategy,
  type NarrationWord,
  type PronunciationRule,
  type SpeechProfile,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { workPath } from '../../../infra/acp-policy.js';
import { createFileAtomic, writeFileAtomic } from '../../../infra/atomic-fs.js';
import type {
  NarrationGenerationBaseline,
  WorkEditorReadPort,
} from '../../../infra/editor-ports.js';
import { isDraftNarrationAsset, pendingAudioPath } from '../../../infra/media/draft-audio.js';
import { sha256 } from '../../../infra/media/scene-files.js';
import { cleanNarrationWav, narrationPcm } from '../../../infra/media/wav.js';
import {
  SpeechGatewayError,
  type SpeechGatewayDependencies,
  type SpeechSynthesisResult,
} from './speech-gateway.js';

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
  emotion?: string | undefined;
  pitch?: number | undefined;
  keepPreviousTake?: boolean;
  /** 只读入口绑定发起会话。待审卡必须通过宿主投影的基线、锁和音频校验。 */
  review?: {
    cards(): ModificationCard[];
    preview(cardId: string): WorkDocument;
    generation(cardId: string): NarrationGenerationBaseline | undefined;
  };
  /** 显式重抽不读写原句缓存，拒绝新候选也不影响旧音频。 */
  freshTake?: boolean;
  pronunciationDict?: readonly PronunciationRule[];
  retimeCommands?: (clipId: string, newDurationTicks: number) => WorkCommand[];
  retimeStrategy?: NarrationRetimeStrategy;
  gateway?: SpeechGatewayDependencies;
  signal?: AbortSignal;
  sentenceTimeoutMs?: number;
  onSentenceComplete?: () => void;
}

/** 宿主合成配音在作品内的归档前缀。 */
export const TTS_ASSET_PREFIX = 'assets/tts-';

export const narrationAudioPath = (digest: string) =>
  TTS_ASSET_PREFIX + digest.slice(0, 12) + '.wav';

export const draftNarrationId = (batchId: string, digest: string) =>
  `tts-draft-${batchId}-${digest}`;

// 显式指定的音色、语速、情感与音调覆盖配置档默认值。索引只存指纹，不保存启动参数或凭据。
export function narrationSettingsHash(
  profile: SpeechProfile | undefined,
  overrides: {
    voiceOverrideHash?: string | undefined;
    speedOverride?: number | undefined;
    emotionOverride?: string | undefined;
    pitchOverride?: number | undefined;
    clipOverridesHash?: string | undefined;
  },
) {
  const base: unknown[] = [
    profile && { ...profile, name: undefined, voice: undefined, speed: undefined },
    overrides.voiceOverrideHash ?? sha256(profile?.voice ?? ''),
    profile?.driver === 'mcp_speech' ? undefined : (overrides.speedOverride ?? profile?.speed),
  ];
  if (
    overrides.emotionOverride !== undefined ||
    overrides.pitchOverride !== undefined ||
    overrides.clipOverridesHash !== undefined
  ) {
    base.push(overrides.emotionOverride, overrides.pitchOverride, overrides.clipOverridesHash);
  }
  return sha256(JSON.stringify(base));
}

/** 记录本次生成所依赖的配置档与词典指纹，供审阅与依赖变更判定使用。 */
export function generationBaseline(
  options: GenerateNarrationOptions & {
    emotionsByClip?: Readonly<Record<string, string>> | undefined;
    speedsByClip?: Readonly<Record<string, number>> | undefined;
  },
  work: WorkDocument,
) {
  const hasEmotions = Boolean(options.emotionsByClip && Object.keys(options.emotionsByClip).length);
  const hasSpeeds = Boolean(options.speedsByClip && Object.keys(options.speedsByClip).length);
  const clipOverridesHash =
    hasEmotions || hasSpeeds
      ? sha256(
          JSON.stringify([
            hasEmotions ? options.emotionsByClip : null,
            hasSpeeds ? options.speedsByClip : null,
          ]),
        )
      : undefined;
  const overrides = {
    voiceOverrideHash: options.voice === undefined ? undefined : sha256(options.voice),
    speedOverride: options.speed,
    ...(options.emotion === undefined ? {} : { emotionOverride: options.emotion }),
    ...(options.pitch === undefined ? {} : { pitchOverride: options.pitch }),
    ...(clipOverridesHash === undefined ? {} : { clipOverridesHash }),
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

export function ensureNarrationArchive(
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
  return readRecording(workPath(directory, relative), id.slice(-64));
}

function readRecording(path: string, digest: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.nlink !== 1) throw new Error('待审配音归档缺失或无效');
  const wav = readFileSync(path);
  if (sha256(wav) !== digest) throw new Error('待审配音已变化，请重新生成');
  const clean = cleanNarrationWav(wav);
  if (!wav.equals(clean.wav)) throw new Error('待审配音含附加数据，请重新生成');
  return { wav, digest, durationTicks: clean.durationTicks };
}

/** 接受配音卡时将受管暂存区的待审 WAV 校验并原子归档到正式资产目录。 */
export function archiveNarrationDraft(directory: string, asset: AssetRecord) {
  const { wav, digest } = readNarrationDraft(directory, asset.id);
  if (asset.location.kind !== 'archived' || asset.location.path !== narrationAudioPath(digest))
    throw new Error('待审配音归档路径无效');
  return ensureNarrationArchive(directory, asset.location.path, wav, digest);
}

/** 直接配音模式下的归档计划：按内容指纹去重，并在需要时返回原子落盘回调。 */
export function narrationArchive(editor: WorkEditorReadPort, bytes: Buffer, durationTicks: number) {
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

export function signalAbortError(signal: AbortSignal): Error {
  const { reason } = signal;
  if (reason instanceof Error && reason.name === 'TimeoutError') return reason;
  return new Error('语音合成已取消');
}

function formatSentenceTimeout(ms: number): string {
  return ms >= 1000 ? `${Math.max(1, Math.round(ms / 1000))} 秒` : `${ms} 毫秒`;
}

export function withSentenceTimeout(
  signal: AbortSignal | undefined,
  sentenceTimeoutMs: number | undefined,
) {
  if (
    sentenceTimeoutMs === undefined ||
    !Number.isFinite(sentenceTimeoutMs) ||
    sentenceTimeoutMs <= 0
  ) {
    return { callSignal: signal, clear: () => {} };
  }
  const sentenceAbort = new AbortController();
  const callSignal = signal
    ? AbortSignal.any([signal, sentenceAbort.signal])
    : sentenceAbort.signal;
  const timer = setTimeout(() => {
    sentenceAbort.abort(
      Object.assign(
        new SpeechGatewayError(
          `单句配音超时（超过 ${formatSentenceTimeout(sentenceTimeoutMs)}无响应）`,
        ),
        { name: 'TimeoutError' },
      ),
    );
  }, sentenceTimeoutMs);
  return { callSignal, clear: () => clearTimeout(timer) };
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

export interface SentenceAudioInput {
  directory: string;
  key: string;
  freshTake?: boolean | undefined;
  text: string;
  reading: string;
  synthesize: () => Promise<Uint8Array | SpeechSynthesisResult>;
  signal?: AbortSignal | undefined;
}

function persistSentenceCache(input: {
  path: string;
  timingPath: string;
  cached: Buffer | undefined;
  bytes: Buffer;
  native: readonly unknown[];
  words: readonly NarrationWord[];
}) {
  const { path, timingPath, cached, bytes, native, words } = input;
  // 先写词表，再发布 WAV 缓存；内容摘要可拒绝中断或重试留下的不匹配词表。
  const wavChanged = !cached?.equals(bytes);
  const wordsChanged = JSON.stringify(native) !== JSON.stringify(words);
  if (!wavChanged && !wordsChanged) return;
  if ((cached && native.length) || words.length) {
    writeFileAtomic(timingPath, JSON.stringify({ sha256: sha256(bytes), words }));
  }
  if (wavChanged) writeFileAtomic(path, bytes);
}

/** 读取或合成单句 WAV 与词时间侧车缓存，取消时绝不落盘半成品缓存。 */
export async function sentenceAudio(input: SentenceAudioInput) {
  const { directory, key, text, reading, synthesize, signal } = input;
  if (signal?.aborted) throw signalAbortError(signal);
  const path = workPath(directory, '.linetest/tts-cache/' + key + '.wav');
  const timingPath = workPath(directory, '.linetest/tts-cache/' + key + '.words.json');
  const cached = !input.freshTake && existsSync(path) ? readFileSync(path) : undefined;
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
  if (!input.freshTake) persistSentenceCache({ path, timingPath, cached, bytes, native, words });
  return { bytes, pcm, words };
}

const DEFAULT_RATE_LIMIT_DELAYS_MS = [1500, 3000, 6000] as const;

/** 遇到上游短暂频控（429 / 并发限流）时按退避间隔自动重试，取消或超时立即中止。 */
export async function retryOnRateLimit<T>(
  run: () => Promise<T>,
  signal?: AbortSignal,
  delaysMs: readonly number[] = DEFAULT_RATE_LIMIT_DELAYS_MS,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await run();
    } catch (error) {
      const waitMs = delaysMs[attempt];
      const retryable =
        error instanceof SpeechGatewayError &&
        error.reason === 'rate_limit' &&
        waitMs !== undefined &&
        !signal?.aborted;
      if (!retryable) throw error;
      await sleep(waitMs, undefined, signal ? { signal } : undefined);
    }
  }
}

type TakeIdentity = { takeId: string; text: string; generation: NarrationGenerationBaseline };

/** 接受后原审阅条件会被清除。仅在缓存目录留参数、原文、候选和音频的联合摘要，绝不存配置明文。 */
function takeMarker(directory: string, identity: TakeIdentity, digest: string) {
  const key = sha256(JSON.stringify([identity.takeId, identity.text, digest, identity.generation]));
  return workPath(directory, '.linetest/tts-cache/' + key + '.take');
}

export function rememberTake(directory: string, identity: TakeIdentity, digest: string) {
  writeFileAtomic(takeMarker(directory, identity, digest), '');
}

/** 缓存标记不能替代文件校验，采用录音也须与已登记的完整指纹一致。 */
export function loadTakeAudio(directory: string, identity: TakeIdentity & { asset: AssetRecord }) {
  const { asset } = identity;
  if (!existsSync(takeMarker(directory, identity, asset.sha256))) return;
  const { location, sha256: digest } = asset;
  if (location.kind !== 'archived' || location.path !== narrationAudioPath(digest)) return;
  const file = workPath(directory, location.path);
  if (existsSync(file)) return readRecording(file, digest);
}
