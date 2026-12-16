import { randomUUID } from 'node:crypto';
import {
  EditProposalSchema,
  type Clip,
  type ModificationCard,
  type NarrationPayload,
  type NarrationWord,
  type Take,
  type WorkDocument,
} from '@linetest/contracts';
import type {
  ProposalBasePort,
  WorkEditorCommandPort,
  WorkEditorProposalPort,
} from '../../../infra/editor-ports.js';
import { sha256 } from '../../../infra/media/scene-files.js';
import { assembleNarration } from './narration-align.js';
import {
  draftNarrationId,
  generationBaseline,
  narrationArchive,
  rememberTake,
  type GenerateNarrationOptions,
  type NarrationSynthesizer,
} from './narration-archive.js';
import { findNarration, reuseMessage, sameNarrationPlan } from './reuse/narration.js';
import { applyNarration } from './narration-drafts-domain.js';
import { narrationCommands, narrationTarget, retimeNarration } from './narration-retime.js';
import { prepareReadingText, redactSecretText } from './speech-gateway.js';

function wordsEqual(next: readonly NarrationWord[], prev: readonly NarrationWord[]): boolean {
  if (next.length !== prev.length) return false;
  return next.every((word, i) => {
    const old = prev[i];
    return (
      Boolean(old) &&
      word.id === old?.id &&
      word.text === old.text &&
      word.startTick === old.startTick &&
      word.endTick === old.endTick
    );
  });
}

function shouldReplaceNarrationTake(input: {
  clip: Clip;
  payload: NarrationPayload;
  assetId: string;
  durationTicks: number;
  words: readonly NarrationWord[];
  keepPreviousTake?: boolean | undefined;
}): boolean {
  const { clip, payload, assetId, durationTicks, words, keepPreviousTake } = input;
  const clippedSource =
    payload.sourceRange !== undefined &&
    (payload.sourceRange.startTick > 0 || payload.sourceRange.endTick < durationTicks);
  return (
    Boolean(keepPreviousTake) ||
    clip.range.endTick - clip.range.startTick !== durationTicks ||
    assetId !== payload.assetId ||
    clippedSource ||
    !wordsEqual(words, payload.words)
  );
}

/** 同一片段可含多句。音频按采样数拼接，候选和排时整批提交。 */
export async function generateNarration(
  editor: WorkEditorCommandPort,
  clipId: string,
  options: GenerateNarrationOptions = {},
  injected?: NarrationSynthesizer,
) {
  const { work, directory } = editor.repo;
  const { clip, take, payload } = narrationTarget(work, clipId);
  if (clip.locks.locked) throw new Error('旁白已定稿，无法重新配音');
  const { bytes, durationTicks, words } = await assembleNarration({
    directory,
    displayText: payload.text,
    original: payload,
    options: {
      ...options,
      pronunciationDict: options.pronunciationDict ?? work.pronunciationDict ?? [],
    },
    injected,
  });
  options.signal?.throwIfAborted();
  if (editor.repo.work !== work) throw new Error('配音期间作品已修改，请重试');

  const { asset, commands, ensureArchive } = narrationArchive(editor, bytes, durationTicks);
  if (
    shouldReplaceNarrationTake({
      clip,
      payload,
      assetId: asset.id,
      durationTicks,
      words,
      keepPreviousTake: options.keepPreviousTake,
    })
  ) {
    const replacement = {
      ...take,
      id: options.keepPreviousTake ? randomUUID() : take.id,
      payload: { ...payload, words, assetId: asset.id, sourceRange: undefined },
    };
    const retime = retimeNarration({ editor, clip, replacement, durationTicks, options });
    commands.push(...narrationCommands(clip, replacement, retime));
  }
  editor.command(commands, ensureArchive);
}

export type NarrationDraftOptions<TBase extends ProposalBasePort = ProposalBasePort> =
  GenerateNarrationOptions & {
    summary?: string | undefined;
    text?: string | undefined;
    takeLabel?: string | undefined;
    supersedesCardId?: string | undefined;
    base?: TBase | undefined;
  };

function commitSynthesizedNarrationCard<TBase extends ProposalBasePort>(input: {
  editor: WorkEditorProposalPort<TBase>;
  base: TBase;
  work: WorkDocument;
  clip: Clip;
  nextTake: Take;
  payload: NarrationPayload;
  text: string;
  summary: string;
  options: NarrationDraftOptions<TBase>;
  generation: ReturnType<typeof generationBaseline>;
  found: ReturnType<typeof findNarration>;
  assembled: { bytes: Buffer; durationTicks: number; words: NarrationWord[] };
}) {
  const { editor, base, work, clip, nextTake, payload, text, summary, options, generation } = input;
  const { bytes, durationTicks, words } = input.assembled;
  const digest = sha256(bytes);
  const assetId = draftNarrationId(randomUUID(), digest);
  nextTake.payload = { ...payload, text, words, assetId, sourceRange: undefined };
  const retime = retimeNarration({
    editor,
    clip,
    replacement: nextTake,
    durationTicks,
    options,
    work,
  });
  const commands = narrationCommands(clip, nextTake, retime);
  const previewTake: Take = { ...nextTake, payload: { ...nextTake.payload, assetId: undefined } };
  const draft = applyNarration({
    domain: editor.domain,
    work,
    commands: narrationCommands(clip, previewTake, retime),
    targets: new Set([clip.id]),
    options: { source: 'agent' },
  });
  const resolvedRange = editor.domain.resolve(draft).clips.find((item) => item.clipId === clip.id)
    ?.range ?? { startTick: clip.range.startTick, endTick: clip.range.startTick + durationTicks };
  const reused = sameNarrationPlan(input.found, commands);
  if (reused) {
    const active = narrationTarget(reused.work, clip.id).payload;
    return {
      card: reused.card,
      durationTicks,
      wordCount: active.words.length,
      audioAssetId: active.assetId,
      range: resolvedRange,
      words: active.words,
      message: reuseMessage,
    };
  }
  rememberTake(editor.repo.directory, { takeId: nextTake.id, text, generation }, digest);
  const card = editor.propose(EditProposalSchema.parse({ summary, commands }), {
    narrationClipIds: [clip.id],
    generation,
    audioDrafts: new Map([[assetId, bytes]]),
    base,
    supersedesCardId: options.supersedesCardId,
  });
  const registered = work.assets.find((item) => item.sha256 === digest);
  return {
    card,
    durationTicks,
    wordCount: words.length,
    audioAssetId: registered?.id ?? assetId,
    range: resolvedRange,
    words,
  };
}

function prepareDraftSpec<TBase extends ProposalBasePort>(
  work: WorkDocument,
  clipId: string,
  options: NarrationDraftOptions<TBase>,
) {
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
  const review = options.takeLabel || options.supersedesCardId ? undefined : options.review;
  return { clip, take, payload, text, summary, nextTake, review };
}

/** ACP 配音入口只将候选和排时打包成待审卡；定稿片段不会触发外部合成。 */
export async function synthesizeNarrationDraft<TBase extends ProposalBasePort = ProposalBasePort>(
  editor: WorkEditorProposalPort<TBase>,
  clipId: string,
  options: NarrationDraftOptions<TBase> = {},
  injected?: NarrationSynthesizer,
): Promise<{
  card: ModificationCard;
  message?: string;
  durationTicks: number;
  wordCount: number;
  audioAssetId?: string | undefined;
  range?: { startTick: number; endTick: number } | undefined;
  words?: NarrationPayload['words'] | undefined;
}> {
  if (options.supersedesCardId !== undefined) {
    editor.resolveOpenCard(options.supersedesCardId, 'supersede');
  }
  const base = options.base ?? editor.proposalBase({ supersedesCardId: options.supersedesCardId });
  const work = base.work;
  const { clip, take, payload, text, summary, nextTake, review } = prepareDraftSpec(
    work,
    clipId,
    options,
  );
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
  options.signal?.throwIfAborted();
  const found = findNarration({
    directory: editor.repo.directory,
    work,
    review,
    generation,
    planId: base.plan?.id,
    targets: [{ clip, take, payload: { ...payload, text } }],
  });
  const assembled =
    found?.audio.get(clipId) ??
    (await assembleNarration({
      directory: editor.repo.directory,
      displayText: text,
      original: payload,
      options: {
        ...options,
        freshTake: Boolean(options.takeLabel),
        pronunciationDict: options.pronunciationDict ?? work.pronunciationDict ?? [],
      },
      injected,
    }));
  options.signal?.throwIfAborted();
  if (editor.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
  if (editor.repo.work !== base.accepted) throw new Error('配音期间作品已修改，请重试');
  return commitSynthesizedNarrationCard({
    editor,
    base,
    work,
    clip,
    nextTake,
    payload,
    text,
    summary,
    options,
    generation,
    found,
    assembled,
  });
}
