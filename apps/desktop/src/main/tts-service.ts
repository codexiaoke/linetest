import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import {
  EditProposalSchema,
  NarrationWordSchema,
  TICKS_PER_SECOND,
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
} from '@linetest/contracts';
import { planNarrationRetime } from '@linetest/core';
import { workPath } from './acp-policy.js';
import { createFileAtomic, writeFileAtomic } from './atomic-fs.js';
import type { WorkDomainPort } from './ports.js';
import { sha256 } from './scene-files.js';
import {
  applyPronunciation,
  prepareReadingText,
  redactSecretText,
  resolveSystemVoice,
  synthesizeWithSpeechGateway,
  type SpeechGatewayDependencies,
  type SpeechSynthesisResult,
} from './speech-gateway.js';
import { narrationPcm, joinNarrationPcm } from './wav.js';
import type { WorkEditor } from './work-editor.js';

/** 旧插件的合成器每次接收一句并返回完整 16 位 PCM WAV。 */
export type TtsSynthesizer = (text: string, voice?: string) => Promise<Uint8Array>;

/** 旁白合成也接受携带原生词时间的结果。 */
export type NarrationSynthesizer = (
  text: string,
  voice?: string,
) => Promise<Uint8Array | SpeechSynthesisResult>;

/** 重配可指定本机配置档、读音和候选策略，排时由调用方规划后与配音一起提交。 */
export interface GenerateNarrationOptions {
  voice?: string | undefined;
  profile?: SpeechProfile;
  speed?: number;
  keepPreviousTake?: boolean;
  pronunciationDict?: readonly PronunciationRule[];
  retimeCommands?: (clipId: string, newDurationTicks: number) => WorkCommand[];
  retimeStrategy?: NarrationRetimeStrategy;
  gateway?: SpeechGatewayDependencies;
  signal?: AbortSignal;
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

function validWords(words: readonly unknown[]) {
  return words.flatMap((value) => {
    const parsed = NarrationWordSchema.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  });
}

function cachedWords(path: string, bytes: Buffer): NarrationWord[] {
  if (!existsSync(path)) return [];
  try {
    const data = JSON.parse(readFileSync(path, 'utf8')) as { sha256?: string; words?: unknown[] };
    return data.sha256 === sha256(bytes) && Array.isArray(data.words) ? validWords(data.words) : [];
  } catch {
    return [];
  }
}

async function sentenceAudio(
  directory: string,
  key: string,
  synthesize: () => Promise<Uint8Array | SpeechSynthesisResult>,
) {
  const path = workPath(directory, '.linetest/tts-cache/' + key + '.wav');
  const timingPath = workPath(directory, '.linetest/tts-cache/' + key + '.words.json');
  if (existsSync(path)) {
    const bytes = readFileSync(path);
    return { bytes, pcm: narrationPcm(bytes), words: cachedWords(timingPath, bytes) };
  }
  const result = await synthesize();
  const bytes = Buffer.from(result instanceof Uint8Array ? result : result.wav);
  const pcm = narrationPcm(bytes);
  const words = result instanceof Uint8Array ? [] : validWords(result.words ?? []);
  // 先写词表，再发布 WAV 缓存；内容摘要可拒绝中断或重试留下的不匹配词表。
  if (words.length) writeFileAtomic(timingPath, JSON.stringify({ sha256: sha256(bytes), words }));
  writeFileAtomic(path, bytes);
  return { bytes, pcm, words };
}

async function assembleNarration(
  directory: string,
  displayText: string,
  original: NarrationPayload,
  options: GenerateNarrationOptions,
  injected?: NarrationSynthesizer,
) {
  const { profile, speed, pronunciationDict, signal } = options;
  const display = prepareReadingText(displayText).normalize('NFC').trim().replace(/\s+/gu, ' ');
  if (!display) throw new Error('旁白文本为空');
  if (profile && !profile.enabled) throw new Error('语音配置已停用');

  const requested = options.voice ?? profile?.voice;
  const voice =
    !injected && !options.gateway?.saySynthesizer && (!profile || profile.driver === 'system_say')
      ? await resolveSystemVoice(requested)
      : requested;
  const synthesize = async (text: string) => {
    if (injected) {
      if (!profile) return injected(text, voice);
      try {
        return await injected(text, voice);
      } catch {
        throw new Error(redactSecretText('语音合成失败，请检查合成器配置', profile));
      }
    }
    return synthesizeWithSpeechGateway(
      {
        text,
        profile: profile ?? defaultProfile,
        ...(voice === undefined ? {} : { voice }),
        ...(speed === undefined ? {} : { speed }),
        ...(signal ? { signal } : {}),
      },
      options.gateway,
    );
  };

  if (signal?.aborted) throw new Error('语音合成已取消');
  mkdirSync(workPath(directory, '.linetest/tts-cache'), { recursive: true });
  const parts = [];
  for (const sentence of sentences.segment(display)) {
    const text = sentence.segment.trim();
    const reading = applyPronunciation(text, pronunciationDict);
    const key = cacheKey(reading.readingText, voice, profile, speed ?? profile?.speed);
    const audio = await sentenceAudio(directory, key, () => synthesize(reading.readingText));
    if (signal?.aborted) throw new Error('语音合成已取消');
    parts.push({ ...audio, text, reading });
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

const draftAssetPrefix = 'tts-draft-';
const narrationAudioPath = (digest: string) => 'assets/tts-' + digest.slice(0, 12) + '.wav';

function ensureNarrationArchive(
  directory: string,
  relative: string,
  bytes: Buffer,
  digest: string,
) {
  const path = workPath(directory, relative);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  // 历史作品或其它待审卡可能仍引用此文件。内容一致时复用，缺失时可原子重建。
  if (!stat) createFileAtomic(path, bytes);
  else if (!stat.isFile() || stat.nlink !== 1 || sha256(readFileSync(path)) !== digest)
    throw new Error('配音归档已被其他内容占用：' + relative);
}

/** ACP 待审录音 ID 携带宿主归档的完整指纹，重开作品也可校验和还原单卡投影。 */
export function isDraftNarrationAsset(id: string) {
  return /^tts-draft-[a-f0-9]{64}$/u.test(id);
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
        const digest = assetId.slice(draftAssetPrefix.length);
        const location = { kind: 'archived' as const, path: narrationAudioPath(digest) };
        const path = workPath(directory, location.path);
        const stat = lstatSync(path, { throwIfNoEntry: false });
        if (!stat?.isFile() || stat.nlink !== 1) throw new Error('待审配音归档缺失或无效');
        const wav = readFileSync(path);
        if (sha256(wav) !== digest) throw new Error('待审配音已变化，请重新生成');
        const durationTicks = narrationPcm(wav).durationTicks;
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
      if (options?.source !== 'agent') return domain.apply(work, commands, options);
      const draft = projectAudio(work, commands);
      return domain.apply(draft.work, draft.commands, options);
    },
    propose(work, proposal) {
      const draft = projectAudio(work, proposal.commands);
      const card = domain.propose(
        draft.work,
        EditProposalSchema.parse({ ...proposal, commands: draft.commands }),
      );
      return { ...card, commands: proposal.commands };
    },
  };
}

function narrationArchive(editor: WorkEditor, bytes: Buffer, durationTicks: number) {
  const digest = sha256(bytes);
  const existing = editor.repo.work.assets.find((asset) => asset.sha256 === digest);
  if (existing && existing.kind !== 'audio') throw new Error('配音指纹与非音频素材冲突');
  const relative =
    existing?.location.kind === 'archived' &&
    existing.licenseStatus === 'owned' &&
    /^assets\/tts-[a-f0-9]{12}\.wav$/.test(existing.location.path)
      ? existing.location.path
      : narrationAudioPath(digest);
  const asset: AssetRecord = {
    ...existing,
    id: existing?.id ?? randomUUID(),
    kind: 'audio',
    sha256: digest,
    durationTicks,
    licenseStatus: 'owned',
    location: { kind: 'archived', path: relative },
  };
  const commands: WorkCommand[] = [];
  if (!existing) commands.push({ type: 'register_asset', asset });
  else if (
    existing.location.kind !== 'archived' ||
    existing.location.path !== relative ||
    existing.licenseStatus !== 'owned' ||
    existing.durationTicks !== durationTicks
  )
    commands.push({ type: 'update_asset', asset });
  return {
    asset,
    commands,
    ensureArchive: () => ensureNarrationArchive(editor.repo.directory, relative, bytes, digest),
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
  if (keepPrevious && !retime.length) return [add, adopt];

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
  if (keepPrevious) commands.push(add);
  commands.push(adopt, { type: 'remove_take', clipId, takeId: temporary.id });
  return commands;
}

function narrationTarget(editor: WorkEditor, clipId: string) {
  const clip = editor.repo.work.tracks
    .filter((track) => track.kind === 'voice')
    .flatMap((track) => track.clips)
    .find((item) => item.id === clipId);
  const take = clip?.takes.find((item) => item.id === clip.activeTakeId);
  if (!clip || !take || take.payload.kind !== 'narration')
    throw new Error('请选择人声轨上的旁白片段');
  return { clip, take, payload: take.payload };
}

function retimeNarration(
  editor: WorkEditor,
  clip: Clip,
  durationTicks: number,
  options: GenerateNarrationOptions,
): WorkCommand[] {
  if (options.retimeCommands && !options.retimeStrategy)
    return clip.range.endTick - clip.range.startTick === durationTicks
      ? []
      : options.retimeCommands(clip.id, durationTicks);
  const startTick =
    editor.domain.resolve(editor.repo.work).clips.find((item) => item.clipId === clip.id)?.range
      .startTick ?? clip.range.startTick;
  const work = editor.repo.work;
  const plan = options.retimeStrategy
    ? planNarrationRetime(work, clip.id, durationTicks, options.retimeStrategy)
    : undefined;
  if (plan?.blockedByLockedClipIds.length)
    throw new Error('旁白排时受定稿锁阻挡：' + plan.blockedByLockedClipIds.join('、'));
  if (clip.range.endTick - clip.range.startTick === durationTicks) return plan?.commands ?? [];
  return [
    ...(plan?.commands ?? []),
    {
      type: 'trim_clip',
      clipId: clip.id,
      range: { startTick, endTick: startTick + durationTicks },
    },
  ];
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
  const { clip, take, payload } = narrationTarget(editor, clipId);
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
      payload: { ...payload, words, assetId: asset.id },
    };
    const retime = retimeNarration(editor, clip, durationTicks, options);
    commands.push(...narrationCommands(clip, replacement, retime));
  }
  editor.command(commands, ensureArchive);
}

type NarrationDraftOptions = GenerateNarrationOptions & {
  summary?: string | undefined;
  text?: string | undefined;
  takeLabel?: string | undefined;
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
}> {
  const { work, directory } = editor.repo;
  const { clip, take, payload } = narrationTarget(editor, clipId);
  const text = options.text ?? payload.text;
  if (!prepareReadingText(text).trim()) throw new Error('旁白文本为空');
  const summary = redactSecretText(
    options.summary?.trim() || `为旁白「${clip.title || clip.id}」合成配音`,
    options.profile,
  );
  const nextTake: Take = {
    ...take,
    id: options.keepPreviousTake === false ? take.id : randomUUID(),
    label: options.takeLabel?.trim() || '配音候选',
    payload: { ...payload, text },
  };

  if (clip.locks.locked) {
    const card = editor.propose(
      EditProposalSchema.parse({ summary, commands: narrationCommands(clip, nextTake, []) }),
      { requireReview: true },
    );
    return {
      card,
      durationTicks: clip.range.endTick - clip.range.startTick,
      wordCount: payload.words.length,
    };
  }

  const { bytes, durationTicks, words } = await assembleNarration(
    directory,
    text,
    payload,
    { ...options, pronunciationDict: options.pronunciationDict ?? work.pronunciationDict ?? [] },
    injected,
  );
  options.signal?.throwIfAborted();
  if (editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
  if (editor.repo.work !== work) throw new Error('配音期间作品已修改，请重试');
  const retime = retimeNarration(editor, clip, durationTicks, options);
  const digest = sha256(bytes);
  const assetId = draftAssetPrefix + digest;
  nextTake.payload = { ...payload, text, words, assetId };
  const proposal = EditProposalSchema.parse({
    summary,
    commands: narrationCommands(clip, nextTake, retime),
  });
  // 只保存不可变的 WAV 与待审卡，素材登记和时间轴变更均在接受时提交。
  ensureNarrationArchive(directory, narrationAudioPath(digest), bytes, digest);
  const card = editor.propose(proposal, { requireReview: true });
  const registered = work.assets.find(({ sha256 }) => sha256 === digest);
  return { card, durationTicks, wordCount: words.length, audioAssetId: registered?.id ?? assetId };
}

/** 提案调用方也可使用与直接配音入口对应的名称。 */
export { synthesizeNarrationDraft as proposeNarration };
