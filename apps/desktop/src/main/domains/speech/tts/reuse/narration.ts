import { isDeepStrictEqual } from 'node:util';
import type {
  ModificationCard,
  NarrationPayload,
  WorkCommand,
  WorkDocument,
} from '@linetest/contracts';
import {
  loadTakeAudio,
  readNarrationDraft,
  rememberTake,
  type GenerateNarrationOptions,
  type generationBaseline,
} from '../narration-archive.js';
import { narrationTargets } from '../narration-retime.js';

type Target = ReturnType<typeof narrationTargets>[number];
type Generation = ReturnType<typeof generationBaseline>;

type NarrationReview = NonNullable<GenerateNarrationOptions['review']>;

export const reuseMessage = '已复用现有同参数录音，未重复建卡或计费。';

function timings(commands: readonly WorkCommand[]) {
  return commands.filter((c) => c.type !== 'add_take' && c.type !== 'switch_take');
}

function pendingProjection(
  review: NarrationReview,
  card: ModificationCard,
  generation: Generation,
) {
  try {
    const baseline = review.generation(card.cardId);
    if (
      !baseline ||
      baseline.profileId !== generation.profileId ||
      baseline.speedOverride !== generation.speedOverride ||
      baseline.emotionOverride !== generation.emotionOverride ||
      baseline.pitchOverride !== generation.pitchOverride ||
      baseline.clipOverridesHash !== generation.clipOverridesHash ||
      baseline.settingsHash !== generation.settingsHash ||
      baseline.dictionaryHash !== generation.dictionaryHash
    )
      return;
    return review.preview(card.cardId);
  } catch {
    // 源稿、词典或排时已变更的旧卡不能阻止本次重新生成。
    return undefined;
  }
}

interface Lookup {
  work: WorkDocument;
  directory: string;
  targets: Target[];
  generation: Generation;
  review: NarrationReview | undefined;
  planId?: string | undefined;
}

function matches(card: ModificationCard, target: Target) {
  return card.commands.some(
    (c) => c.type === 'add_take' && c.clipId === target.clip.id && c.take.id === target.take.id,
  );
}

function takeAudio(input: Lookup, work: WorkDocument, current: Target, draftId?: string) {
  const { clip, take, payload } = current;
  if (payload.sourceRange || !payload.assetId) return;
  const asset = work.assets.find((a) => a.id === payload.assetId);
  if (asset?.kind !== 'audio' || asset.durationTicks !== clip.range.endTick - clip.range.startTick)
    return;
  let audio;
  try {
    audio = draftId
      ? readNarrationDraft(input.directory, draftId)
      : loadTakeAudio(input.directory, {
          takeId: take.id,
          text: payload.text,
          asset,
          generation: input.generation,
        });
  } catch {
    // 暂存或归档音频缺失、损坏时回退重新合成，不阻断本次配音。
    return;
  }
  if (audio && audio.durationTicks === asset.durationTicks && audio.digest === asset.sha256)
    return { bytes: audio.wav, durationTicks: audio.durationTicks, words: payload.words };
}

function candidate(input: Lookup, card: ModificationCard, work: WorkDocument) {
  const selected = new Map(narrationTargets(work).map((t) => [t.clip.id, t]));
  const audio = new Map<
    string,
    { bytes: Buffer; durationTicks: number; words: NarrationPayload['words'] }
  >();
  for (const target of input.targets) {
    const current = selected.get(target.clip.id);
    if (!current || current.payload.text !== target.payload.text) return;
    const command = card.commands.find(
      (c) => c.type === 'add_take' && c.clipId === current.clip.id && c.take.id === current.take.id,
    );
    const payload = command?.type === 'add_take' ? command.take.payload : undefined;
    const draftId = payload?.kind === 'narration' ? payload.assetId : undefined;
    if (card.status === 'pending' && !draftId) return;
    const assembled = takeAudio(
      input,
      work,
      current,
      card.status === 'pending' ? draftId : undefined,
    );
    if (!assembled) return;
    audio.set(target.clip.id, assembled);
  }
  return { card, work, audio };
}

/** 只复用有确定来源的整组请求；显式返修、重抽由调用端排除。 */
export function findNarration(input: Lookup) {
  const review = input.review;
  if (!review) return;
  const cards = review.cards().reverse();
  // 分次接受的录音也可以共同复用；回执沿用第一段的真实来源卡。
  const sources = input.targets.map((t) =>
    cards.find((c) => c.status === 'accepted' && matches(c, t)),
  );
  const accepted = sources.every(Boolean) ? sources[0] : undefined;
  if (accepted) {
    const result = candidate(input, accepted, input.work);
    if (result) return result;
  }
  for (const card of cards) {
    if (card.status !== 'pending' || card.planError || card.plan?.id !== input.planId) continue;
    const takes = card.commands.filter(
      (c) => c.type === 'add_take' && c.take.payload.kind === 'narration',
    );
    if (
      takes.length !== input.targets.length ||
      !takes.every((c) => 'clipId' in c && input.targets.some((t) => t.clip.id === c.clipId))
    )
      continue;
    const work = pendingProjection(review, card, input.generation);
    if (!work) continue;
    const result = candidate(input, card, work);
    if (result) return result;
  }
}

/** 先按请求重新计算排时和主画同步；实际会移动或裁切的命令不同就必须另提卡。 */
export function sameNarrationPlan(
  found: ReturnType<typeof findNarration>,
  commands: readonly WorkCommand[],
) {
  if (!found) return;
  const planned = timings(commands);
  const previous = found.card.status === 'pending' ? timings(found.card.commands) : [];
  return isDeepStrictEqual(planned, previous) ? found : undefined;
}

/** 仅记录即将制卡的候选，重用结果不会留下新缓存。 */
export function rememberBatch(
  directory: string,
  generation: Generation,
  commands: readonly WorkCommand[],
) {
  for (const command of commands) {
    if (command.type !== 'add_take' || command.take.payload.kind !== 'narration') continue;
    const { text, assetId } = command.take.payload;
    if (assetId)
      rememberTake(directory, { takeId: command.take.id, text, generation }, assetId.slice(-64));
  }
}
