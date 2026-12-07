import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  EditProposalSchema,
  TICKS_PER_SECOND,
  type AssetRecord,
  type Clip,
  type ModificationCard,
  type Take,
  type NarrationWord,
  type WorkCommand,
} from '@linetest/contracts';
import { workPath } from './acp-policy.js';
import { createFileAtomic, writeFileAtomic } from './atomic-fs.js';
import { sha256 } from './scene-files.js';
import { narrationPcm, joinNarrationPcm } from './wav.js';
import type { WorkEditor } from './work-editor.js';

/** 注入的本机合成器每次只接收一句，返回完整的 16 位 PCM WAV。 */
export type TtsSynthesizer = (text: string, voice?: string) => Promise<Uint8Array>;
const run = promisify(execFile);
const sentences = new Intl.Segmenter('zh', { granularity: 'sentence' });
const wordSegments = new Intl.Segmenter('zh', { granularity: 'word' });

// 同一宿主复用系统的声线清单，命中本次会话的配音缓存时无需再次启动 say。
let installedVoices: { name: string; locale: string }[] | undefined;
async function systemVoice(requested?: string) {
  if (process.platform !== 'darwin') throw new Error('本机免费配音需要 macOS 系统语音服务');
  if (!installedVoices) {
    const { stdout } = await run('/usr/bin/say', ['-v', '?'], { timeout: 10_000 }).catch(
      (cause: unknown) => {
        throw new Error('无法读取 macOS 系统语音列表', { cause });
      },
    );
    installedVoices = [...stdout.matchAll(/^(.+?)\s+([a-z]{2,3}[_-][\w-]+)\s+#/gm)].flatMap(
      ([, name, locale]) => (name && locale ? [{ name: name.trim(), locale }] : []),
    );
  }
  const chosen =
    installedVoices.find((v) => v.name === requested) ??
    installedVoices.find((v) => v.name === 'Tingting') ??
    installedVoices.find((v) => v.locale.startsWith('zh'));
  return chosen?.name;
}

/** 每句 say 最多运行两分钟；成功、超时或失败都会清理私有临时目录。 */
const synthesizeWithSay: TtsSynthesizer = async (text, voice) => {
  const dir = mkdtempSync(join(tmpdir(), 'linetest-say-'));
  const path = join(dir, 'sentence.wav');
  try {
    await run(
      '/usr/bin/say',
      [...(voice ? ['-v', voice] : []), '-o', path, '--data-format=LEI16@44100', '--', text],
      { timeout: 120_000, killSignal: 'SIGKILL' },
    );
    return readFileSync(path);
  } catch (cause) {
    throw new Error('系统配音失败，请检查 macOS 已安装的声线', { cause });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

function normalized(text: string) {
  return text.normalize('NFC').trim().replace(/\s+/gu, ' ');
}
function cacheKey(text: string, voice: string | undefined) {
  return sha256(text + '\0' + (voice ?? 'system-default'));
}

/** 先匹配原有词组的位置，再给新增文字分词。相同词按出现顺序领取旧 ID，保留跨片段锚点。 */
function tokenize(text: string, old: Map<string, string[]>) {
  const tokens: { text: string; id: string; weight: number }[] = [];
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
    tokens.push({ id, text: token, weight: part.isWordLike ? [...token].length : 2 });
  }
  return tokens;
}

function alignSentence(
  text: string,
  start: number,
  end: number,
  old: Map<string, string[]>,
): NarrationWord[] {
  const tokens = tokenize(text, old);
  const total = tokens.reduce((sum, token) => sum + token.weight, 0);
  const available = end - start - tokens.length;
  if (available < 0) throw new Error('配音样本过短，无法生成有序词时间');
  let weight = 0,
    cursor = start;
  return tokens.map((token, index) => {
    weight += token.weight;
    const endTick = start + index + 1 + Math.round((available * weight) / total);
    const word = { id: token.id, text: token.text, startTick: cursor, endTick };
    cursor = endTick;
    return word;
  });
}

async function sentenceAudio(
  directory: string,
  text: string,
  voice: string | undefined,
  synthesize: TtsSynthesizer,
) {
  const path = workPath(directory, '.linetest/tts-cache/' + cacheKey(text, voice) + '.wav');
  const cached = existsSync(path);
  const bytes = cached ? readFileSync(path) : Buffer.from(await synthesize(text, voice));
  const pcm = narrationPcm(bytes);
  if (!cached) writeFileAtomic(path, bytes);
  return { pcm, bytes, text };
}

function narrationArchive(editor: WorkEditor, bytes: Buffer, key: string, durationTicks: number) {
  const digest = sha256(bytes);
  const existing = editor.repo.work.assets.find((asset) => asset.sha256 === digest);
  const relative =
    existing?.location.kind === 'archived' &&
    existing.licenseStatus === 'owned' &&
    /^assets\/tts-[a-f0-9]{12}\.wav$/.test(existing.location.path)
      ? existing.location.path
      : 'assets/tts-' + key.slice(0, 12) + '.wav';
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
    ensureArchive() {
      const path = workPath(editor.repo.directory, relative);
      // 已有归档可能仍被历史快照引用，禁止用不同内容覆盖。缺失的同内容归档允许从缓存恢复。
      if (existsSync(path)) {
        if (sha256(readFileSync(path)) !== digest)
          throw new Error('配音归档已被其他内容占用：' + relative);
      } else createFileAtomic(path, bytes);
    },
  };
}

function narrationCommands(
  clip: Clip,
  take: Take,
  replacement: Take,
  range: Clip['range'],
): WorkCommand[] {
  const clipId = clip.id;
  const temporary = { ...replacement, id: randomUUID() };
  // 裁切会改写所有候选的局部词表与源入点。仅临时采用新声轨执行裁切，再按原顺序放回各候选。
  // 切换采用者的全过程由内核检查，其他已定稿片段所挂的词若移动，整批操作都会拒绝。
  const commands: WorkCommand[] = [
    { type: 'add_take', clipId, take: temporary },
    { type: 'switch_take', clipId, takeId: temporary.id },
    ...clip.takes.map((t) => ({ type: 'remove_take' as const, clipId, takeId: t.id })),
  ];
  if (clip.range.endTick - clip.range.startTick !== range.endTick - range.startTick)
    commands.push({ type: 'trim_clip', clipId, range });
  for (const original of clip.takes)
    commands.push({
      type: 'add_take',
      clipId,
      take: original.id === take.id ? replacement : original,
    });
  commands.push(
    { type: 'switch_take', clipId, takeId: take.id },
    { type: 'remove_take', clipId, takeId: temporary.id },
  );
  return commands;
}

/** 同一片段可含多句。音频按实际采样数拼接，词时间只在所属句内估算，整批命令只发布一次。 */
export async function generateNarration(
  editor: WorkEditor,
  clipId: string,
  requested?: string,
  injected?: TtsSynthesizer,
) {
  const { work, directory } = editor.repo;
  const clip = work.tracks
    .filter((t) => t.kind === 'voice')
    .flatMap((t) => t.clips)
    .find((c) => c.id === clipId);
  const take = clip?.takes.find((t) => t.id === clip.activeTakeId);
  if (!clip || !take || take.payload.kind !== 'narration')
    throw new Error('请选择人声轨上的旁白片段');
  if (clip.locks.locked) throw new Error('旁白已定稿，无法重新配音');
  const text = normalized(take.payload.text);
  if (!text) throw new Error('旁白文本为空');
  const voice = injected ? requested : await systemVoice(requested);
  mkdirSync(workPath(directory, '.linetest/tts-cache'), { recursive: true });
  const parts = [];
  for (const sentence of sentences.segment(text))
    parts.push(
      await sentenceAudio(directory, sentence.segment.trim(), voice, injected ?? synthesizeWithSay),
    );
  const first = parts[0];
  if (!first) throw new Error('旁白文本为空');
  const bytes = parts.length === 1 ? first.bytes : joinNarrationPcm(parts.map((p) => p.pcm));
  const old = new Map<string, string[]>();
  for (const word of take.payload.words) {
    const ids = old.get(word.text) ?? [];
    ids.push(word.id);
    old.set(word.text, ids);
  }
  let frames = 0,
    durationTicks = 0;
  const words = parts.flatMap(({ pcm, text }) => {
    const start = durationTicks;
    frames += pcm.frames;
    durationTicks = Math.round((frames * TICKS_PER_SECOND) / pcm.sampleRate);
    return alignSentence(text, start, durationTicks, old);
  });
  const { asset, commands, ensureArchive } = narrationArchive(
    editor,
    bytes,
    cacheKey(text, voice),
    durationTicks,
  );
  const originalWords = take.payload.words;
  if (
    clip.range.endTick - clip.range.startTick !== durationTicks ||
    asset.id !== take.payload.assetId ||
    !words.every((word, i) => {
      const old = originalWords[i];
      return (
        old &&
        word.id === old.id &&
        word.text === old.text &&
        word.startTick === old.startTick &&
        word.endTick === old.endTick
      );
    }) ||
    words.length !== originalWords.length
  ) {
    const replacement = { ...take, payload: { ...take.payload, words, assetId: asset.id } };
    const startTick =
      editor.domain.resolve(work).clips.find((c) => c.clipId === clipId)?.range.startTick ??
      clip.range.startTick;
    commands.push(
      ...narrationCommands(clip, take, replacement, {
        startTick,
        endTick: startTick + durationTicks,
      }),
    );
  }
  editor.command(commands, ensureArchive);
}

/**
 * 供 ACP `synthesize_narration` 工具调用的配音提案入口：
 * - 若片段已定稿锁死，直接返回受锁阻挡修改卡且不触发外部 TTS；
 * - 合成 WAV 归档后将新旁白候选与精准时长打包为待审修改卡，创作者点击「试看」即可立刻试听并自动播放。
 */
export async function synthesizeNarrationDraft(
  editor: WorkEditor,
  clipId: string,
  options: {
    summary?: string | undefined;
    text?: string | undefined;
    voice?: string | undefined;
    takeLabel?: string | undefined;
  } = {},
  injected?: TtsSynthesizer,
): Promise<{
  card: ModificationCard;
  durationTicks: number;
  wordCount: number;
  audioAssetId?: string | undefined;
}> {
  const { work, directory } = editor.repo;
  const clip = work.tracks
    .filter((t) => t.kind === 'voice')
    .flatMap((t) => t.clips)
    .find((c) => c.id === clipId);
  const take = clip?.takes.find((t) => t.id === clip.activeTakeId);
  if (!clip || !take || take.payload.kind !== 'narration')
    throw new Error('请选择人声轨上的旁白片段');
  const text = normalized(options.text ?? take.payload.text);
  if (!text) throw new Error('旁白文本为空');
  const summary = options.summary?.trim() || `为旁白「${clip.title || clip.id}」合成配音`;

  if (clip.locks.locked) {
    const blockedTakeId = randomUUID();
    const card = editor.propose(
      EditProposalSchema.parse({
        summary,
        commands: [
          {
            type: 'add_take',
            clipId,
            take: {
              id: blockedTakeId,
              label: options.takeLabel?.trim() || '配音候选',
              payload: { kind: 'narration', text, words: take.payload.words },
            },
          },
          { type: 'switch_take', clipId, takeId: blockedTakeId },
        ],
      }),
    );
    return {
      card,
      durationTicks: clip.range.endTick - clip.range.startTick,
      wordCount: take.payload.words.length,
    };
  }

  const voice = injected ? options.voice : await systemVoice(options.voice);
  mkdirSync(workPath(directory, '.linetest/tts-cache'), { recursive: true });
  const parts = [];
  for (const sentence of sentences.segment(text)) {
    const segment = sentence.segment.trim();
    if (!segment) continue;
    parts.push(await sentenceAudio(directory, segment, voice, injected ?? synthesizeWithSay));
  }
  const first = parts[0];
  if (!first) throw new Error('旁白文本为空');
  const bytes = parts.length === 1 ? first.bytes : joinNarrationPcm(parts.map((p) => p.pcm));
  const old = new Map<string, string[]>();
  for (const word of take.payload.words) {
    const ids = old.get(word.text) ?? [];
    ids.push(word.id);
    old.set(word.text, ids);
  }
  let frames = 0;
  let durationTicks = 0;
  const words = parts.flatMap(({ pcm, text: sentenceText }) => {
    const start = durationTicks;
    frames += pcm.frames;
    durationTicks = Math.round((frames * TICKS_PER_SECOND) / pcm.sampleRate);
    return alignSentence(sentenceText, start, durationTicks, old);
  });
  const {
    asset,
    commands: archiveCommands,
    ensureArchive,
  } = narrationArchive(editor, bytes, cacheKey(text, voice), durationTicks);
  // 音频资产以不可变内容指纹落盘并登记到资产表（不触碰任何轨道片段），保障修改卡「试看」立刻可发声。
  if (archiveCommands.length > 0) editor.command(archiveCommands, ensureArchive);
  else ensureArchive();

  const nextTakeId = randomUUID();
  const startTick =
    editor.domain.resolve(editor.repo.work).clips.find((c) => c.clipId === clipId)?.range
      .startTick ?? clip.range.startTick;
  const proposalCommands: unknown[] = [
    {
      type: 'add_take',
      clipId,
      take: {
        id: nextTakeId,
        label: options.takeLabel?.trim() || '配音候选',
        payload: { kind: 'narration', text, words, assetId: asset.id },
      },
    },
    { type: 'switch_take', clipId, takeId: nextTakeId },
  ];
  if (clip.range.endTick - clip.range.startTick !== durationTicks) {
    proposalCommands.push({
      type: 'trim_clip',
      clipId,
      range: { startTick, endTick: startTick + durationTicks },
    });
  }
  const card = editor.propose(EditProposalSchema.parse({ summary, commands: proposalCommands }));
  return {
    card,
    durationTicks,
    wordCount: words.length,
    audioAssetId: asset.id,
  };
}
