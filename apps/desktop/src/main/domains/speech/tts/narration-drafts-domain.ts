import {
  EditProposalSchema,
  type AnchorSpec,
  type Clip,
  type ResolvedTimeline,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { isDraftNarrationAsset } from '../../../infra/media/draft-audio.js';
import type { WorkDomainPort } from '../../../infra/ports.js';
import { narrationAudioPath, readNarrationDraft } from './narration-archive.js';

export function draftNarrationTargets(commands: readonly WorkCommand[]) {
  return new Set(
    commands.flatMap((command) =>
      command.type === 'add_take' &&
      command.take.payload.kind === 'narration' &&
      isDraftNarrationAsset(command.take.payload.assetId ?? '')
        ? [command.clipId]
        : [],
    ),
  );
}

function activePayload(clip: Clip | undefined) {
  return clip?.takes.find(({ id }) => id === clip.activeTakeId)?.payload;
}

function hasWordAnchor(clip: Clip | undefined, cueId: string): boolean {
  if (!clip) return false;
  if (clip.cues.some(({ id }) => id === cueId)) return true;
  const payload = activePayload(clip);
  return payload?.kind === 'narration' && payload.words.some(({ id }) => id === cueId);
}

function collectClipAnchors(
  clip: Clip,
  wasInvalid: boolean,
  isInvalid: boolean,
): Array<{ anchor: AnchorSpec; unresolved: boolean }> {
  const refs: Array<{ anchor: AnchorSpec; unresolved: boolean }> = [];
  if (!wasInvalid && clip.anchor) refs.push({ anchor: clip.anchor, unresolved: isInvalid });
  for (const effect of clip.effects) {
    if (effect.anchor) refs.push({ anchor: effect.anchor, unresolved: false });
  }
  const payload = activePayload(clip);
  if (payload?.kind !== 'primitive_scene') return refs;
  for (const { timing } of payload.actions) {
    if ('anchor' in timing) refs.push({ anchor: timing.anchor, unresolved: false });
  }
  return refs;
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
  const oldInvalid = new Set(domain.resolve(before).unresolved.map(({ clipId }) => clipId));
  const newInvalid = new Set(domain.resolve(after).unresolved.map(({ clipId }) => clipId));
  const lost = new Set<string>();
  for (const { clip, trackId } of old.values()) {
    const anchors = collectClipAnchors(clip, oldInvalid.has(clip.id), newInvalid.has(clip.id));
    for (const { anchor, unresolved } of anchors) {
      if (!targets.has(anchor.targetClipId)) continue;
      const target = old.get(anchor.targetClipId);
      if (!target || target.trackId === trackId) continue;
      const hadWord =
        !target.clip.cues.some(({ id }) => id === anchor.cueId) &&
        hasWordAnchor(target.clip, anchor.cueId);
      if (!hadWord) continue;
      if (unresolved || !hasWordAnchor(next.get(anchor.targetClipId), anchor.cueId)) {
        lost.add(`${clip.id}（词锚 ${anchor.cueId}）`);
      }
    }
  }
  if (lost.size)
    throw new Error('配音将使跨轨词锚失效，请先重新挂靠或保留旧词：' + [...lost].join('、'));
}

export function assertNarrationTrackClear(
  timeline: ResolvedTimeline,
  targets: ReadonlySet<string>,
) {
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

export interface ApplyNarrationInput {
  domain: WorkDomainPort;
  work: WorkDocument;
  commands: readonly WorkCommand[];
  targets: Set<string>;
  options?: Parameters<WorkDomainPort['apply']>[2];
}

export function applyNarration(input: ApplyNarrationInput): WorkDocument {
  const { domain, work, commands, targets, options } = input;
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
    if (clip && original) {
      clip.takes = clip.takes.map((take) =>
        take.id === clip.activeTakeId
          ? take
          : (original.takes.find(({ id }) => id === take.id) ?? take),
      );
    }
    return updated;
  }, work);
  assertNarrationTrackClear(domain.resolve(next), targets);
  return next;
}

function projectDraftAudio(
  directory: string,
  work: WorkDocument,
  commands: readonly WorkCommand[],
) {
  const assets = [...work.assets];
  const assetIds = new Map<string, string>();
  const mapped = commands.map((command) => {
    if (command.type !== 'add_take' || command.take.payload.kind !== 'narration') return command;
    const { assetId } = command.take.payload;
    if (!assetId || !isDraftNarrationAsset(assetId) || work.assets.some(({ id }) => id === assetId))
      return command;
    let projectedId = assetIds.get(assetId);
    if (!projectedId) {
      const { digest, durationTicks } = readNarrationDraft(directory, assetId);
      const location = { kind: 'archived' as const, path: narrationAudioPath(digest) };
      const existing = assets.find((item) => item.sha256 === digest);
      // 等待审阅期间可能登记或撤销同指纹录音，按当前清单确定采用 ID。
      if (existing && existing.kind !== 'audio') throw new Error('配音指纹与非音频素材冲突');
      projectedId = existing?.id ?? assetId;
      if (!existing) {
        assets.push({
          id: projectedId,
          kind: 'audio',
          sha256: digest,
          durationTicks,
          licenseStatus: 'owned',
          location,
        });
      }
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

function directNarrationTargets(commands: readonly WorkCommand[]): Set<string> {
  const switches = new Map(
    commands.flatMap((command) =>
      command.type === 'switch_take' ? [[command.clipId, command.takeId] as const] : [],
    ),
  );
  return new Set(
    commands.flatMap((command) =>
      command.type === 'add_take' &&
      command.take.payload.kind === 'narration' &&
      switches.get(command.clipId) === command.take.id
        ? [command.clipId]
        : [],
    ),
  );
}

/** 待审音频只随单卡投影进入作品，接受时和配音、排时一并进入同一条撤销记录。 */
export function withNarrationDrafts(domain: WorkDomainPort, directory: string): WorkDomainPort {
  return {
    ...domain,
    apply(work, commands, options) {
      if (options?.source !== 'agent') {
        const targets = directNarrationTargets(commands);
        return applyNarration({ domain, work, commands, targets, options });
      }
      const targets = draftNarrationTargets(commands);
      const draft = projectDraftAudio(directory, work, commands);
      return applyNarration({
        domain,
        work: draft.work,
        commands: draft.commands,
        targets,
        options,
      });
    },
    propose(work, proposal) {
      const targets = draftNarrationTargets(proposal.commands);
      const draft = projectDraftAudio(directory, work, proposal.commands);
      const card = domain.propose(
        draft.work,
        EditProposalSchema.parse({ ...proposal, commands: draft.commands }),
      );
      if (card.status === 'pending' && targets.size) {
        applyNarration({
          domain,
          work: draft.work,
          commands: draft.commands,
          targets,
          options: { source: 'agent' },
        });
      }
      return { ...card, commands: proposal.commands };
    },
  };
}
