import { isDeepStrictEqual } from 'node:util';
import type {
  EditProposal,
  ModificationCard,
  SpeechProfile,
  TickRange,
  WorkDocument,
} from '@linetest/contracts';
import { resolvedCardAnchors, talkingHeadReplacementBaseline } from '@linetest/core';
import { sha256 } from '../../../infra/media/scene-files.js';
import type { WorkDomainPort } from '../../../infra/ports.js';
import {
  assertNarrationAnchorsPreserved,
  draftNarrationTargets,
  narrationSettingsHash,
} from '../../speech/index.js';
import type { CardConditions } from '../storage/work-index-db.js';
import {
  STALE_NARRATION,
  STALE_REPLACEMENT,
  TALKING_HEAD_REPLACEMENT_PREFIX,
  sameRange,
  type PreparedAudio,
} from './work-editor-types.js';

export function replacementHash(
  work: WorkDocument,
  commands: EditProposal['commands'],
  inPlan: boolean,
): string {
  const ids = commands.flatMap((c) => (c.type === 'remove_clip' ? [c.clipId] : []));
  // 同方案前卡的原声会从草稿 ID 变为正式 ID。仅替换原片内的原声标识，按实际内容指纹比较。
  let normalized = work;
  if (inPlan) {
    const tracks = work.tracks.map((track) => ({
      ...track,
      clips: track.clips.map((clip) => {
        if (!ids.includes(clip.id)) return clip;
        const source = structuredClone(clip);
        for (const { payload } of source.takes) {
          if (payload.kind !== 'media' || payload.sourceAudio?.mode !== 'on') continue;
          const audio = payload.sourceAudio;
          const asset = work.assets.find((a) => a.id === audio.assetId);
          if (!asset || asset.kind !== 'audio') throw new Error(STALE_REPLACEMENT);
          audio.assetId = asset.sha256;
        }
        return source;
      }),
    }));
    normalized = { ...work, tracks };
  }
  const baseline = talkingHeadReplacementBaseline(normalized, ids);
  if (!baseline) throw new Error(STALE_REPLACEMENT);
  return sha256(baseline);
}

export function resolvedRanges(domain: WorkDomainPort, work: WorkDocument) {
  const { clips, unresolved } = domain.resolve(work);
  const invalid = new Set(unresolved.map(({ clipId }) => clipId));
  return new Map(
    clips.map(({ clipId, trackId, range }) => [
      clipId,
      { clipId, trackId, range, resolved: !invalid.has(clipId) },
    ]),
  );
}

export interface NarrationConditionsInput {
  readonly domain: WorkDomainPort;
  readonly before: WorkDocument;
  readonly card: ModificationCard;
  readonly targetIds: readonly string[];
  readonly projected?: WorkDocument | undefined;
}

export function buildNarrationConditions(input: NarrationConditionsInput) {
  const { domain, before, card, targetIds, projected } = input;
  const ranges = resolvedRanges(domain, before);
  const targets = targetIds.map((clipId) => {
    const clip = before.tracks.flatMap(({ clips }) => clips).find(({ id }) => id === clipId);
    const source = clip?.takes.find(({ id }) => id === clip.activeTakeId);
    const timing = ranges.get(clipId);
    if (source?.payload.kind !== 'narration' || !timing) throw new Error(STALE_NARRATION);
    return {
      clipId,
      sourceTakeId: source.id,
      sourceTextHash: sha256(source.payload.text),
      range: timing.range,
    };
  });
  const touched = new Set(
    card.commands.flatMap((command) => ('clipId' in command ? [command.clipId] : [])),
  );
  if (projected) {
    for (const [clipId, next] of resolvedRanges(domain, projected)) {
      const old = ranges.get(clipId);
      if (
        old &&
        (!sameRange(old.range, next.range) ||
          old.trackId !== next.trackId ||
          old.resolved !== next.resolved)
      )
        touched.add(clipId);
    }
  }
  return {
    targets,
    touchedRanges: [...ranges.values()].filter(({ clipId }) => touched.has(clipId)),
  };
}

function verifyHtmlTargetCondition(
  domain: WorkDomainPort,
  work: WorkDocument,
  htmlTarget: NonNullable<CardConditions['htmlTarget']>,
) {
  const clip = work.tracks.flatMap((t) => t.clips).find((c) => c.id === htmlTarget.clipId);
  const current = resolvedRanges(domain, work).get(htmlTarget.clipId);
  if (
    !current?.resolved ||
    !sameRange(current.range, htmlTarget.range) ||
    clip?.activeTakeId !== htmlTarget.takeId
  )
    throw new Error('目标片段或点击时间已变更，请重新生成界面复刻修改卡');
  if (clip.locks.locked || clip.locks.elementIds.length)
    throw new Error('目标片段或元素已定稿，不能切换界面复刻候选');
}

function verifyReplacementCondition(
  work: WorkDocument,
  card: ModificationCard,
  conditions: CardConditions,
) {
  const removesWithoutGap = card.commands.some(
    (c) => c.type === 'remove_clip' && c.closeGap === false,
  );
  const isTalkingHeadReplace =
    Boolean(conditions.talkingHead) ||
    card.commands.some(
      (c) => c.type === 'add_clip' && c.clip.id.startsWith(TALKING_HEAD_REPLACEMENT_PREFIX),
    );
  if (!removesWithoutGap || !isTalkingHeadReplace) return;
  const baseline = conditions.talkingHead?.replacementHash;
  if (!baseline || baseline !== replacementHash(work, card.commands, !!card.plan))
    throw new Error(STALE_REPLACEMENT);
}

function verifyNarrationGenerationBaseline(
  work: WorkDocument,
  narration: NonNullable<CardConditions['narration']>,
  speechProfile?: (profileId?: string) => SpeechProfile | undefined,
) {
  const baseline = narration.generation;
  if (
    !baseline ||
    (baseline.usesWorkDictionary &&
      baseline.dictionaryHash !== sha256(JSON.stringify(work.pronunciationDict ?? [])))
  )
    throw new Error('读音词典已变化或缺少生成基线，请重新生成配音修改卡');
  if (
    speechProfile &&
    baseline.settingsHash !== narrationSettingsHash(speechProfile(baseline.profileId), baseline)
  )
    throw new Error('配音音色或配置已变化，请重新生成配音修改卡');
}

function verifyNarrationBaseline(input: {
  domain: WorkDomainPort;
  speechProfile?: ((profileId?: string) => SpeechProfile | undefined) | undefined;
  work: WorkDocument;
  card: ModificationCard;
  narration: CardConditions['narration'];
}) {
  const { domain, speechProfile, work, card, narration } = input;
  const targets = draftNarrationTargets(card.commands);
  if (
    card.commands.some((command) => command.type === 'remove_take' && targets.has(command.clipId))
  )
    throw new Error('旧版配音卡会覆盖原候选，请重新生成配音修改卡');
  if (narration === undefined && targets.size) throw new Error(STALE_NARRATION);
  if (!narration) return;
  const current = buildNarrationConditions({
    domain,
    before: work,
    card,
    targetIds: narration.targets.map(({ clipId }) => clipId),
  });
  if (targets.size) verifyNarrationGenerationBaseline(work, narration, speechProfile);
  const ranges = resolvedRanges(domain, work);
  const targetChanged = current.targets.some((target, i) => {
    const source = narration.targets[i];
    return (
      !source ||
      target.sourceTakeId !== source.sourceTakeId ||
      target.sourceTextHash !== source.sourceTextHash ||
      !sameRange(target.range, source.range)
    );
  });
  const rangeChanged = narration.touchedRanges.some((baseline) => {
    const now = ranges.get(baseline.clipId);
    return (
      !now ||
      !sameRange(now.range, baseline.range) ||
      now.trackId !== baseline.trackId ||
      now.resolved !== baseline.resolved
    );
  });
  if (targetChanged || rangeChanged) throw new Error(STALE_NARRATION);
}

export interface VerifyConditionsInput {
  readonly domain: WorkDomainPort;
  readonly speechProfile?: ((profileId?: string) => SpeechProfile | undefined) | undefined;
  readonly work: WorkDocument;
  readonly card: ModificationCard;
  readonly conditions: CardConditions;
}

export function verifyCardConditions(input: VerifyConditionsInput) {
  const { domain, speechProfile, work, card, conditions } = input;
  if (conditions.htmlTarget) verifyHtmlTargetCondition(domain, work, conditions.htmlTarget);
  verifyReplacementCondition(work, card, conditions);
  verifyNarrationBaseline({ domain, speechProfile, work, card, narration: conditions.narration });
}

export interface SceneSlotOptions {
  templateClipId?: string;
  anchored?: boolean;
  isHtml?: boolean;
}

function assertNoOverlapConflict(
  clipId: string,
  context: {
    trackKind: 'main' | 'overlay';
    locked: ReadonlySet<string>;
    anchored: boolean;
    isHtml: boolean;
  },
) {
  const { trackKind, locked, anchored, isHtml } = context;
  if (isHtml && locked.has(clipId)) throw new Error('界面复刻目标区间与定稿片段冲突');
  if (anchored && locked.has(clipId)) throw new Error('模板词锚落点与定稿片段冲突');
  if (trackKind === 'main') {
    const kind = isHtml ? '界面复刻' : '模板';
    throw new Error(kind + '目标区间已占用，请选择主画面轨上的空位，或传 clipId 原位替换已有片段');
  }
}

/**
 * 校验模板和界面复刻插入目标轨道与时间区间：
 * - 允许主画面轨（main）或叠加轨（overlay），拒绝音频/人声/标记轨；
 * - 主画面轨使用解析后的半开区间防重叠（投影与接受时均检查最新状态）；
 * - 界面复刻与词锚模板在叠加轨也要避开同轨已定稿的区间。
 */
export function assertSceneSlotAvailable(
  domain: WorkDomainPort,
  work: WorkDocument,
  slot: { trackId: string; range: TickRange },
  options: SceneSlotOptions = {},
) {
  const { templateClipId, anchored = false, isHtml = false } = options;
  const track = work.tracks.find(({ id }) => id === slot.trackId);
  if (!track || (track.kind !== 'main' && track.kind !== 'overlay'))
    throw new Error((isHtml ? '界面复刻' : '模板') + '须插入主画面轨或叠加轨');
  if (track.kind === 'overlay' && !anchored && !isHtml) return;
  const locked = new Set(
    track.clips.filter((c) => c.locks.locked || c.locks.elementIds.length).map((c) => c.id),
  );
  const overlapping = domain
    .resolve(work)
    .clips.filter(
      (clip) =>
        clip.trackId === slot.trackId &&
        clip.clipId !== templateClipId &&
        clip.range.startTick < slot.range.endTick &&
        slot.range.startTick < clip.range.endTick,
    );
  for (const clip of overlapping)
    assertNoOverlapConflict(clip.clipId, { trackKind: track.kind, locked, anchored, isHtml });
}

function assertExclusiveMainSlot(
  domain: WorkDomainPort,
  work: WorkDocument,
  exclusiveMainClipId: string,
) {
  const timeline = domain.resolve(work);
  if (timeline.unresolved.some((c) => c.clipId === exclusiveMainClipId))
    throw new Error('模板词锚失效，请重新选择目标词或节点');
  const template = timeline.clips.find(({ clipId }) => clipId === exclusiveMainClipId);
  if (!template) throw new Error('模板片段不在目标轨道');
  const inserted = work.tracks
    .find((t) => t.id === template.trackId)
    ?.clips.find((c) => c.id === template.clipId);
  const payload = inserted?.takes.find((t) => t.id === inserted.activeTakeId)?.payload;
  assertSceneSlotAvailable(
    domain,
    work,
    { trackId: template.trackId, range: template.range },
    {
      templateClipId: template.clipId,
      anchored: !!inserted?.anchor,
      isHtml: payload?.kind === 'custom_scene' && payload.runtime === 'html',
    },
  );
}

function assertAudioClipsNonOverlapping(
  domain: WorkDomainPort,
  work: WorkDocument,
  audioClipIds: ReadonlySet<string>,
  isTalkingHead: boolean,
) {
  if (!audioClipIds.size) return;
  const { clips } = domain.resolve(work);
  for (const { clipId, trackId, range } of clips) {
    if (!audioClipIds.has(clipId)) continue;
    // 制卡后轨道可能已有新片段。接受时用最新的解析区间检查，避免两张卡叠放。
    const overlaps = clips.some(
      (other) =>
        other.clipId !== clipId &&
        other.trackId === trackId &&
        other.range.startTick < range.endTick &&
        range.startTick < other.range.endTick,
    );
    if (overlaps)
      throw new Error(
        isTalkingHead
          ? '口播精剪的目标轨道已被占用或定稿，请重新生成'
          : '音频轨道已被占用，请重新生成音频包装',
      );
  }
}

export function applyPreparedCard(
  domain: WorkDomainPort,
  audio: PreparedAudio,
  conditions: CardConditions,
): WorkDocument {
  if (conditions.narration && !draftNarrationTargets(audio.proposal.commands).size)
    throw new Error('原配音请求受定稿锁阻挡，请重新生成配音修改卡');
  const work = domain.apply(audio.work, audio.proposal.commands, { source: 'agent' });
  if (conditions.anchors?.length) {
    const current = resolvedCardAnchors(work, audio.proposal);
    for (const ref of conditions.anchors) {
      if (!current.some((item) => isDeepStrictEqual(item, ref)))
        throw new Error(
          `片段 ${ref.clipId} 的挂靠目标 ${ref.targetClipId} / ${ref.cueId} 已失效，请重新挂靠`,
        );
    }
  }
  if (conditions.narration) {
    assertNarrationAnchorsPreserved(
      domain,
      audio.work,
      work,
      new Set(conditions.narration.targets.map(({ clipId }) => clipId)),
    );
  }
  if (conditions.exclusiveMainClipId)
    assertExclusiveMainSlot(domain, work, conditions.exclusiveMainClipId);
  assertAudioClipsNonOverlapping(domain, work, audio.clips, !!conditions.talkingHead);
  return work;
}
