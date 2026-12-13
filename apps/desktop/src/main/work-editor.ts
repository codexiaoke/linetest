import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
} from 'node:fs';
import { basename } from 'node:path';
import { assertCutBase, assertEditBaseText, talkingHeadReplacementBaseline } from '@linetest/core';
import {
  EditProposalSchema,
  formatShortCardId,
  variableAffectedClips,
  ModificationCardSchema,
  WorkDocumentSchema,
  type AssetRecord,
  type ChatMessage,
  type EditProposal,
  type ModificationCard,
  type TickRange,
  type Take,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { workPath } from './acp-policy.js';
import { createFileAtomic } from './atomic-fs.js';
import { publishedName, readReviewedSource, sha256 } from './scene-files.js';
import type { WorkDomainPort } from './ports.js';
import { SessionLog } from './session-log.js';
import {
  archiveNarrationDraft,
  assertNarrationAnchorsPreserved,
  draftNarrationTargets,
  readNarrationDraft,
} from './tts-service.js';
import { MAX_VOICE_BYTES, prepareVoiceExtract, VOICE_EXTRACT_PREFIX } from './voice-extract.js';
import { narrationPcm } from './wav.js';
import {
  audioPackageDraftId,
  cardAudioIds,
  isDraftNarrationAsset,
  pendingAudioPath,
  voiceExtractDraftId,
  type CardConditions,
  type VideoVoice,
} from './work-index-db.js';
import { WorkRepository } from './work-repository.js';
import { cardChange, projectCardUndo, type HistoryStep } from './card-history.js';

function proposalOf(card: ModificationCard): EditProposal {
  return {
    summary: card.summary,
    commands: card.commands,
    tunableParams: card.tunableParams,
    stagingScenePaths: card.stagingScenePaths,
  };
}

const sameRange = (a: TickRange, b: TickRange) =>
  a.startTick === b.startTick && a.endTick === b.endTick;
const staleNarration = '旁白原稿或时间轴已变更，请重新生成配音修改卡';
const staleReplacement = '原片或后续片段已变更，请重新生成精剪卡';
const undoCardMessage = '撤销卡不能再撤销，如需恢复原修改请让用户用撤销快捷键或重新制卡';

/** 把替换卡标记保留在生成片段的身份中，整行审阅条件遗失时仍能拒绝危险的旧卡。 */
export const TALKING_HEAD_REPLACEMENT_PREFIX = 'talking-head-replace-';

/** 仅供带声小样混音。返回本卡校验过的暂存相对路径，正式素材仍走原登记。 */
export type PreviewAudioResolver = (assetId: string) => string | undefined;

function replacementHash(work: WorkDocument, commands: EditProposal['commands']) {
  const ids = commands.flatMap((c) => (c.type === 'remove_clip' ? [c.clipId] : []));
  const baseline = talkingHeadReplacementBaseline(work, ids);
  if (!baseline) throw new Error(staleReplacement);
  return sha256(baseline);
}
const terminalStatusLabels = {
  accepted: '已接受',
  undone: '已撤销',
  rejected: '已拒绝',
  superseded: '已被取代',
  withdrawn: '已撤回',
};

/** 正式作品、单卡投影和撤销栈都归宿主；任何磁盘失败先回滚文件转正，再向调用方抛错。 */
export class WorkEditor {
  private undoStack: HistoryStep[] = [];
  private redoStack: HistoryStep[] = [];
  private undoReasons = new Map<string, string | undefined>();
  private previewId: string | undefined;
  constructor(
    readonly repo: WorkRepository,
    readonly log: SessionLog,
    readonly domain: WorkDomainPort,
    private readonly changed: () => void,
    private readonly shouldAutoAccept: () => boolean = () => false,
  ) {}
  get undoCount() {
    return this.undoStack.length;
  }
  get redoCount() {
    return this.redoStack.length;
  }
  /** 仅在工作台快照上投影撤销资格。作品变更后失效，流式对话广播期间复用检查结果。 */
  reviewSession() {
    const state = this.log.state;
    const messages = state.messages.map((message) => ({
      ...message,
      items: message.items.map((item) => {
        if (item.kind !== 'modification') return item;
        const { card } = item;
        if (card.undoOfCardId ? card.status !== 'pending' : card.status !== 'accepted') return item;
        const id = card.undoOfCardId ?? card.cardId;
        if (!this.undoReasons.has(id)) {
          try {
            this.projectUndo(id);
            this.undoReasons.set(id, undefined);
          } catch (error) {
            this.undoReasons.set(id, error instanceof Error ? error.message : '无法撤销这张修改');
          }
        }
        return { ...item, card: { ...card, undoBlockedReason: this.undoReasons.get(id) } };
      }),
    }));
    return { ...state, messages };
  }
  private projectUndo(id: string) {
    const { card } = this.log.card(id);
    if (card.undoOfCardId) throw new Error(undoCardMessage);
    if (card.status === 'undone') throw new Error('这张修改已撤销');
    if (card.status !== 'accepted') throw new Error('只能撤销已接受的修改');
    return projectCardUndo(this.undoStack, this.repo.work, id);
  }
  /** 切换或清除会话前，先释放当前会话的试看。 */
  endPreview() {
    this.previewId = undefined;
  }
  view() {
    const base = this.repo.work;
    if (this.previewId) {
      const card = this.log.card(this.previewId).card;
      const work = this.projectCard(card);
      return {
        status: 'preview',
        cardId: card.cardId,
        workDirectory: this.repo.directory,
        work,
        timeline: this.domain.resolve(work),
      };
    }
    return {
      status: 'base',
      workDirectory: this.repo.directory,
      work: base,
      timeline: this.domain.resolve(base),
    };
  }
  /** 只为指定卡生成内存投影，保持工作台当前的试看状态；支持完整 ID 或 8 位短 ID。 */
  previewCard(cardId: string) {
    const { card } = this.log.resolveCard(cardId);
    if (card.status !== 'pending') throw new Error('只能抽取未受定稿锁阻挡的待审修改卡');
    const base = this.repo.work;
    const work = this.projectCard(card);
    const stagedSources: ReadonlyMap<string, string> = new Map(
      this.repo
        .verifyCard(card)
        .map((file) => [file.name, readReviewedSource(this.repo.directory, file).toString('utf8')]),
    );
    // 导演可以抽检工作台正在试看的另一张卡，权限只绑定本次投影的完整卡号。
    const resolvePreviewAudio: PreviewAudioResolver = (id) => {
      const path = pendingAudioPath(id);
      if (!path || audioPackageDraftId.test(id)) return;
      // 已接受的配音可能沿用草稿 ID，不能凭前缀把正式素材重定向到暂存区。
      if (base.assets.some((asset) => asset.id === id)) return;
      const current = this.log.card(card.cardId).card;
      if (current.status !== 'pending') throw new Error('只能读取待审修改卡的音频');
      const asset = work.assets.find((item) => item.id === id);
      if (
        !cardAudioIds(current).has(id) ||
        asset?.kind !== 'audio' ||
        asset.sha256 !== id.slice(-64)
      )
        throw new Error('音频草稿不属于当前待审卡');
      if (voiceExtractDraftId.test(id)) this.readExtractFile(path, asset.sha256);
      else readNarrationDraft(this.repo.directory, id);
      return path;
    };
    return { work, stagedSources, resolvePreviewAudio };
  }

  /**
   * 校验目标属于当前作品当前会话；只有撤回工具可对已接受卡发起撤销审阅。
   * 支持完整 cardId 或 8 位短 ID（可带 `#` 前缀），短 ID 匹配多张卡时直接拒绝。
   */
  resolveOpenCard(cardRef: string, action: 'supersede' | 'withdraw') {
    const verb = action === 'supersede' ? '取代' : '撤回';
    const entry = this.log.resolveCard(cardRef, (normalized) => {
      const inOtherConversation = this.repo.index
        .messages()
        .flatMap(({ items }) => items)
        .some(
          (item) =>
            item.kind === 'modification' &&
            (item.card.cardId === normalized ||
              (normalized.length === 8 &&
                item.card.cardId.slice(0, 8).toLowerCase() === normalized.toLowerCase())),
        );
      if (inOtherConversation) {
        throw new Error(`修改卡 ${cardRef} 不属于当前会话，无法${verb}`);
      }
    });
    const { status } = entry.card;
    if (action === 'withdraw' && entry.card.undoOfCardId) throw new Error(undoCardMessage);
    if (action === 'withdraw' && status === 'accepted') return entry;
    if (status !== 'pending' && status !== 'blocked_by_lock') {
      throw new Error(
        `修改卡 ${formatShortCardId(entry.card.cardId)} ${terminalStatusLabels[status]}，无法${verb}`,
      );
    }
    return entry;
  }

  private resolvedRanges(work: WorkDocument) {
    const { clips, unresolved } = this.domain.resolve(work);
    const invalid = new Set(unresolved.map(({ clipId }) => clipId));
    return new Map(
      clips.map(({ clipId, trackId, range }) => [
        clipId,
        { clipId, trackId, range, resolved: !invalid.has(clipId) },
      ]),
    );
  }

  private narrationConditions(
    card: ModificationCard,
    targetIds: readonly string[],
    projected?: WorkDocument,
  ) {
    const before = this.repo.work;
    const ranges = this.resolvedRanges(before);
    const targets = targetIds.map((clipId) => {
      const clip = before.tracks.flatMap(({ clips }) => clips).find(({ id }) => id === clipId);
      const source = clip?.takes.find(({ id }) => id === clip.activeTakeId);
      const timing = ranges.get(clipId);
      if (source?.payload.kind !== 'narration' || !timing) throw new Error(staleNarration);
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
      for (const [clipId, next] of this.resolvedRanges(projected)) {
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

  private verifyConditions(card: ModificationCard, conditions: CardConditions) {
    const { htmlTarget } = conditions;
    if (htmlTarget) {
      const clip = this.repo.work.tracks
        .flatMap((t) => t.clips)
        .find((c) => c.id === htmlTarget.clipId);
      const current = this.resolvedRanges(this.repo.work).get(htmlTarget.clipId);
      if (
        !current?.resolved ||
        !sameRange(current.range, htmlTarget.range) ||
        clip?.activeTakeId !== htmlTarget.takeId
      )
        throw new Error('目标片段或点击时间已变更，请重新生成界面复刻修改卡');
      if (clip.locks.locked || clip.locks.elementIds.length)
        throw new Error('目标片段或元素已定稿，不能切换界面复刻候选');
    }
    if (
      card.commands.some((c) => c.type === 'remove_clip' && c.closeGap === false) &&
      (conditions.talkingHead ||
        card.commands.some(
          (c) => c.type === 'add_clip' && c.clip.id.startsWith(TALKING_HEAD_REPLACEMENT_PREFIX),
        ))
    ) {
      const baseline = conditions.talkingHead?.replacementHash;
      if (!baseline || baseline !== replacementHash(this.repo.work, card.commands))
        throw new Error(staleReplacement);
    }
    const { narration } = conditions;
    const targets = draftNarrationTargets(card.commands);
    if (
      card.commands.some((command) => command.type === 'remove_take' && targets.has(command.clipId))
    )
      throw new Error('旧版配音卡会覆盖原候选，请重新生成配音修改卡');
    if (narration === undefined && targets.size) throw new Error(staleNarration);
    if (!narration) return;
    const current = this.narrationConditions(
      card,
      narration.targets.map(({ clipId }) => clipId),
    );
    const ranges = this.resolvedRanges(this.repo.work);
    if (
      current.targets.some((target, i) => {
        const source = narration.targets[i];
        return (
          !source ||
          target.sourceTakeId !== source.sourceTakeId ||
          target.sourceTextHash !== source.sourceTextHash ||
          !sameRange(target.range, source.range)
        );
      }) ||
      narration.touchedRanges.some((baseline) => {
        const now = ranges.get(baseline.clipId);
        return (
          !now ||
          !sameRange(now.range, baseline.range) ||
          now.trackId !== baseline.trackId ||
          now.resolved !== baseline.resolved
        );
      })
    )
      throw new Error(staleNarration);
  }

  /**
   * 校验模板和界面复刻插入目标轨道与时间区间：
   * - 允许主画面轨（main）或叠加轨（overlay），拒绝音频/人声/标记轨；
   * - 主画面轨使用解析后的半开区间防重叠（投影与接受时均检查最新状态）；
   * - 界面复刻与词锚模板在叠加轨也要避开同轨已定稿的区间。
   */
  assertSceneSlot(
    trackId: string,
    range: TickRange,
    work = this.repo.work,
    {
      templateClipId,
      anchored = false,
      isHtml = false,
    }: { templateClipId?: string; anchored?: boolean; isHtml?: boolean } = {},
  ) {
    const track = work.tracks.find(({ id }) => id === trackId);
    const kind = isHtml ? '界面复刻' : '模板';
    if (!track || (track.kind !== 'main' && track.kind !== 'overlay'))
      throw new Error(kind + '须插入主画面轨或叠加轨');
    if (track.kind === 'overlay' && !anchored && !isHtml) return;
    const locked = new Set(
      track.clips.filter((c) => c.locks.locked || c.locks.elementIds.length).map((c) => c.id),
    );
    for (const clip of this.domain.resolve(work).clips) {
      if (
        clip.trackId !== trackId ||
        clip.clipId === templateClipId ||
        clip.range.startTick >= range.endTick ||
        range.startTick >= clip.range.endTick
      )
        continue;
      if (isHtml && locked.has(clip.clipId)) throw new Error('界面复刻目标区间与定稿片段冲突');
      if (anchored && locked.has(clip.clipId)) throw new Error('模板词锚落点与定稿片段冲突');
      if (track.kind === 'main')
        throw new Error(
          kind + '目标区间已占用，请选择主画面轨上的空位，或传 clipId 原位替换已有片段',
        );
    }
  }

  /** 文件句柄固定物理原件，校验链接数、上限和卡中的指纹后才提供 WAV。 */
  private readExtractFile(relative: string, digest: string) {
    const path = workPath(this.repo.directory, relative);
    const fd = openSync(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_VOICE_BYTES)
        throw new Error('原声文件不是有效的单链接 WAV 或已超过大小上限');
      // 固定初始分配大小，即使读取时文件增长也不会突破内存上限。
      const bytes = Buffer.allocUnsafe(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const count = readSync(fd, bytes, offset, bytes.length - offset, null);
        if (!count) break;
        offset += count;
      }
      const after = fstatSync(fd);
      if (
        offset !== stat.size ||
        after.nlink !== 1 ||
        after.size !== stat.size ||
        sha256(bytes) !== digest
      )
        throw new Error('原声文件指纹已变化，请重新生成精剪卡');
      return bytes;
    } finally {
      closeSync(fd);
    }
  }

  /** 只有当前正在试看的卡可读取自己的暂存原声，不能凭猜测的草稿 ID 读取其他卡。 */
  readPreviewVoice(id: string) {
    const path = pendingAudioPath(id);
    if (!voiceExtractDraftId.test(id) || !path || !this.previewId)
      throw new Error('原声修改卡未在试看');
    const { card } = this.log.card(this.previewId);
    if (card.status !== 'pending' || !cardAudioIds(card).has(id))
      throw new Error('原声不属于当前试看卡');
    return this.readExtractFile(path, id.slice(-64));
  }

  /** 跨卡复用已经抽过的原声。待审文件只在宿主内核验后复制给独立的新卡，不共享草稿 ID。 */
  reusableVideoVoice(video: AssetRecord) {
    const { work, index } = this.repo;
    for (const track of work.tracks) {
      for (const clip of track.clips) {
        for (const { payload } of clip.takes) {
          if (
            payload.kind !== 'media' ||
            payload.assetId !== video.id ||
            payload.sourceAudio?.mode !== 'on'
          )
            continue;
          const { assetId } = payload.sourceAudio;
          const asset = work.assets.find((a) => a.id === assetId);
          if (asset) return { asset };
        }
      }
    }
    for (const card of index.pendingCards()) {
      const conditions = index.cardConditions(card.cardId);
      const match =
        conditions?.videoVoices?.find((v) => v.videoSha256 === video.sha256) ??
        conditions?.talkingHead;
      if (match?.videoSha256 !== video.sha256) continue;
      const asset = work.assets.find((a) => a.sha256 === match.voice.sha256);
      if (asset?.kind === 'audio' && asset.location.kind === 'archived') return { asset };
      const path = pendingAudioPath(match.voice.id);
      if (
        path &&
        voiceExtractDraftId.test(match.voice.id) &&
        cardAudioIds(card).has(match.voice.id)
      )
        return { asset: match.voice, bytes: this.readExtractFile(path, match.voice.sha256) };
    }
  }

  /** 口播和普通视频共用同一套暂存与转正检查。只有接受时才读取待写入的原声。 */
  private resolveVideoVoice(
    work: WorkDocument,
    cut: VideoVoice,
    accepting: boolean,
    staged: Map<string, Buffer>,
  ) {
    const video = work.assets.find((a) => a.id === cut.videoId);
    if (video?.kind !== 'video' || video.sha256 !== cut.videoSha256)
      throw new Error('口播视频登记已变化，请重新生成精剪卡');
    const draft = cut.voice;
    let asset = work.assets.find((a) => a.sha256 === draft.sha256);
    if (asset && (asset.kind !== 'audio' || asset.location.kind !== 'archived'))
      throw new Error('原声归档登记已变化');
    if (asset && staged.has(asset.id)) return asset;
    const pending = voiceExtractDraftId.test(draft.id) && pendingAudioPath(draft.id);
    if (accepting && pending) {
      const bytes = this.readExtractFile(pending, draft.sha256);
      const prepared = prepareVoiceExtract(work, {
        bytes,
        sha256: draft.sha256,
        durationTicks: narrationPcm(bytes).durationTicks,
        licenseStatus: video.licenseStatus,
      });
      asset = prepared.asset;
      if (prepared.bytes) staged.set(asset.id, prepared.bytes);
    }
    if (!asset && !pending) throw new Error('原声归档已移除，请重新生成精剪卡');
    if (!asset) asset = draft;
    if (accepting && !staged.has(asset.id)) this.readExtractFile(asset.location.path, asset.sha256);
    return asset;
  }

  /** 接受时用最新归档登记去重，改写所有同步旁白的素材引用。 */
  private prepareTalkingHead(
    work: WorkDocument,
    proposal: EditProposal,
    cut: NonNullable<CardConditions['talkingHead']>,
    accepting: boolean,
  ) {
    const clips = new Set(
      proposal.commands.flatMap((c) => (c.type === 'add_clip' ? [c.clip.id] : [])),
    );
    const staged = new Map<string, Buffer>();
    const draft = cut.voice;
    const voice = this.resolveVideoVoice(work, cut, accepting, staged);
    const commands = proposal.commands.map((command) => {
      if (command.type === 'set_visual_theme')
        return {
          ...command,
          visualTheme: { ...work.visualTheme, subtitleStyle: command.visualTheme.subtitleStyle },
        };
      if (command.type !== 'add_clip') return command;
      const target = work.tracks.find((track) => track.id === command.trackId);
      const kind = command.clip.takes[0]?.payload.kind === 'narration' ? 'voice' : 'main';
      if (target && target.kind !== kind)
        throw new Error('口播精剪的目标轨道类型已变化，请重新生成');
      if (voice.id === draft.id) return command;
      const takes = command.clip.takes.map((take) =>
        take.payload.kind === 'narration' && take.payload.assetId === draft.id
          ? { ...take, payload: { ...take.payload, assetId: voice.id } }
          : take,
      );
      return { ...command, clip: { ...command.clip, takes } };
    });
    return {
      work: work.assets.includes(voice) ? work : { ...work, assets: [...work.assets, voice] },
      proposal: { ...proposal, commands },
      clips,
      staged,
    };
  }

  /** 每个音频包装卡拥有独立暂存文件。投影按最新清单去重并保留原资产的授权状态。 */
  private prepareAudio(
    work: WorkDocument,
    proposal: EditProposal,
    conditions: CardConditions = {},
    accepting = false,
  ) {
    if (conditions.talkingHead)
      return this.prepareTalkingHead(work, proposal, conditions.talkingHead, accepting);
    const clips = new Set<string>();
    const staged = new Map<string, Buffer>();
    if (
      !conditions.videoVoices &&
      ![...cardAudioIds(proposal)].some((id) => audioPackageDraftId.test(id))
    )
      return { work, proposal, clips, staged };
    const assets = [...work.assets];
    // 分镜卡可同时引用多个视频、底乐。先投影原声，再在同一份登记表中处理底乐。
    const voices = new Map<string, { draftId: string; assetId: string }>();
    for (const source of conditions.videoVoices ?? []) {
      const voice = this.resolveVideoVoice({ ...work, assets }, source, accepting, staged);
      if (!assets.includes(voice)) assets.push(voice);
      voices.set(source.videoId, { draftId: source.voice.id, assetId: voice.id });
    }
    const bindVoice = (take: Take): Take => {
      const { payload } = take;
      if (payload.kind !== 'media' || payload.sourceAudio?.mode !== 'on') return take;
      const voice = voices.get(payload.assetId);
      if (!voice || voice.draftId !== payload.sourceAudio.assetId)
        throw new Error('原声与视频不匹配');
      return {
        ...take,
        payload: { ...payload, sourceAudio: { mode: 'on', assetId: voice.assetId } },
      };
    };
    const ids = new Map<string, string>();
    const commands = proposal.commands.map((command) => {
      if (command.type === 'add_take') return { ...command, take: bindVoice(command.take) };
      if (command.type !== 'add_clip') return command;
      const takes = command.clip.takes.map((take) => {
        if (take.payload.kind !== 'media') return take;
        const draftId = take.payload.assetId;
        const digest = audioPackageDraftId.exec(draftId)?.[1];
        const path = pendingAudioPath(draftId);
        if (!digest || !path) return bindVoice(take);
        clips.add(command.clip.id);
        let assetId = ids.get(draftId);
        if (!assetId) {
          const full = workPath(this.repo.directory, path);
          const stat = lstatSync(full, { throwIfNoEntry: false });
          if (!stat?.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024)
            throw new Error('待审音频缺失或无效，请重新生成音频包装');
          const bytes = readFileSync(full);
          if (sha256(bytes) !== digest) throw new Error('待审音频已变化，请重新生成音频包装');
          const existing = assets.find(({ sha256 }) => sha256 === digest);
          if (existing && existing.kind !== 'audio') throw new Error('音频指纹与其他素材冲突');
          if (existing) assetId = existing.id;
          else {
            const { durationTicks } = narrationPcm(bytes);
            const asset: AssetRecord = {
              id: 'audio-package-' + digest,
              kind: 'audio',
              sha256: digest,
              durationTicks,
              licenseStatus: 'owned',
              location: { kind: 'archived', path },
            };
            assetId = asset.id;
            assets.push(asset);
            staged.set(assetId, bytes);
          }
          ids.set(draftId, assetId);
        }
        return { ...take, payload: { ...take.payload, assetId } };
      });
      return { ...command, clip: { ...command.clip, takes } };
    });
    return {
      work: assets.length !== work.assets.length ? { ...work, assets } : work,
      proposal: { ...proposal, commands },
      clips,
      staged,
    };
  }

  private projectCard(
    card: ModificationCard,
    conditions = this.repo.index.cardConditions(card.cardId) ?? {},
  ) {
    if (card.undoOfCardId) return this.projectUndo(card.undoOfCardId);
    this.verifyConditions(card, conditions);
    const audio = this.prepareAudio(this.repo.work, proposalOf(card), conditions);
    if (
      card.commands.some(
        (c) => c.type === 'edit_take' || c.type === 'set_cut' || c.type === 'remove_cut',
      )
    )
      this.recheck(card, audio);
    return this.applyCard(audio, conditions);
  }

  private applyCard(audio: ReturnType<WorkEditor['prepareAudio']>, conditions: CardConditions) {
    if (conditions.narration && !draftNarrationTargets(audio.proposal.commands).size)
      throw new Error('原配音请求受定稿锁阻挡，请重新生成配音修改卡');
    const work = this.domain.apply(audio.work, audio.proposal.commands, { source: 'agent' });
    if (conditions.narration)
      assertNarrationAnchorsPreserved(
        this.domain,
        this.repo.work,
        work,
        new Set(conditions.narration.targets.map(({ clipId }) => clipId)),
      );
    if (conditions.exclusiveMainClipId) {
      const timeline = this.domain.resolve(work);
      if (timeline.unresolved.some((c) => c.clipId === conditions.exclusiveMainClipId))
        throw new Error('模板词锚失效，请重新选择目标词或节点');
      const template = timeline.clips.find(
        ({ clipId }) => clipId === conditions.exclusiveMainClipId,
      );
      if (!template) throw new Error('模板片段不在目标轨道');
      const inserted = work.tracks
        .find((t) => t.id === template.trackId)
        ?.clips.find((c) => c.id === template.clipId);
      const payload = inserted?.takes.find((t) => t.id === inserted.activeTakeId)?.payload;
      this.assertSceneSlot(template.trackId, template.range, work, {
        templateClipId: template.clipId,
        anchored: !!inserted?.anchor,
        isHtml: payload?.kind === 'custom_scene' && payload.runtime === 'html',
      });
    }
    if (audio.clips.size) {
      const { clips } = this.domain.resolve(work);
      for (const { clipId, trackId, range } of clips) {
        if (!audio.clips.has(clipId)) continue;
        // 制卡后轨道可能已有新片段。接受时用最新的解析区间检查，避免两张卡叠放。
        if (
          clips.some(
            (other) =>
              other.clipId !== clipId &&
              other.trackId === trackId &&
              other.range.startTick < range.endTick &&
              range.startTick < other.range.endTick,
          )
        )
          throw new Error(
            conditions.talkingHead
              ? '口播精剪的目标轨道已被占用或定稿，请重新生成'
              : '音频轨道已被占用，请重新生成音频包装',
          );
      }
    }
    return work;
  }

  private removeAudioFiles(paths: Iterable<string>) {
    for (const path of paths) {
      try {
        rmSync(workPath(this.repo.directory, path), { force: true });
      } catch (error) {
        console.error('清理音频文件失败', error);
      }
    }
  }

  propose(
    value: EditProposal,
    {
      requireReview = false,
      audioDrafts = new Map<string, Buffer>(),
      narrationClipIds,
      talkingHead,
      videoVoices,
      htmlTarget,
      exclusiveMainClipId,
      supersedesCardId,
    }: {
      requireReview?: boolean;
      audioDrafts?: ReadonlyMap<string, Buffer>;
      narrationClipIds?: readonly string[];
      talkingHead?: CardConditions['talkingHead'];
      videoVoices?: VideoVoice[];
      htmlTarget?: CardConditions['htmlTarget'];
      exclusiveMainClipId?: string;
      supersedesCardId?: string | undefined;
    } = {},
  ) {
    const input = EditProposalSchema.parse(value);
    // 取代校验前置：被取代卡必须存在于当前作品当前会话且仍待审，否则拒绝本次提案且不触碰磁盘。
    const supersedeTarget =
      supersedesCardId !== undefined
        ? this.resolveOpenCard(supersedesCardId, 'supersede')
        : undefined;
    if (supersedeTarget && this.repo.requiresReopen)
      throw new Error('请重新打开作品以恢复磁盘状态');
    if (input.stagingScenePaths.length) {
      // 同一会话内通过 supersedesCardId 明确取代旧卡时，允许新卡接管旧卡持有的暂存文件；
      // 未传 supersedesCardId 或暂存文件归属其他待审卡时仍拒绝，并提示可用 supersedesCardId 取代的具体短 ID。
      const otherOwners = new Map<string, ModificationCard>();
      for (const pending of this.repo.index.pendingCards()) {
        if (supersedeTarget && pending.cardId === supersedeTarget.card.cardId) continue;
        for (const path of pending.stagingScenePaths) {
          if (!otherOwners.has(path)) otherOwners.set(path, pending);
        }
      }
      const conflictPath = input.stagingScenePaths.find((path) => otherOwners.has(path));
      if (conflictPath) {
        const owner = otherOwners.get(conflictPath);
        if (owner) {
          const shortId = formatShortCardId(owner.cardId);
          const inCurrentSession = this.log.state.messages.some((message) =>
            message.items.some(
              (item) => item.kind === 'modification' && item.card.cardId === owner.cardId,
            ),
          );
          throw new Error(
            inCurrentSession
              ? `暂存文件已关联待审卡 ${shortId}，可用 supersedesCardId 取代 ${shortId} 以接管该暂存文件`
              : `暂存文件已关联待审卡 ${shortId}（位于其他会话），无法直接引用`,
          );
        }
        throw new Error('暂存文件已关联待审卡');
      }
    }
    const ids = new Set(
      [...cardAudioIds(input)].filter(
        (id) => !this.repo.work.assets.some((asset) => asset.id === id),
      ),
    );
    if (ids.size !== audioDrafts.size || [...ids].some((id) => !audioDrafts.has(id)))
      throw new Error('只能使用本次提案生成的暂存音频');
    const created: string[] = [];
    let saved = false;
    let card: ModificationCard;
    let supersededCard: ModificationCard | undefined;
    try {
      for (const [id, bytes] of audioDrafts) {
        const path = pendingAudioPath(id);
        if (!path) throw new Error('待审音频标识不合法');
        if (isDraftNarrationAsset(id) || voiceExtractDraftId.test(id))
          mkdirSync(workPath(this.repo.directory, '.linetest/pending-audio'), {
            recursive: true,
            mode: 0o700,
          });
        createFileAtomic(workPath(this.repo.directory, path), bytes);
        created.push(path);
      }
      const conditions: CardConditions = {
        exclusiveMainClipId,
        talkingHead,
        videoVoices,
        htmlTarget,
      };
      if (talkingHead && input.commands.some((c) => c.type === 'remove_clip')) {
        conditions.talkingHead = {
          ...talkingHead,
          replacementHash: replacementHash(this.repo.work, input.commands),
        };
      }
      const audio = this.prepareAudio(this.repo.work, input, conditions);
      card = ModificationCardSchema.parse({
        ...this.domain.propose(audio.work, audio.proposal),
        commands: input.commands,
        ...(supersedeTarget ? { supersedesCardId: supersedeTarget.card.cardId } : {}),
      });
      if (card.status !== 'pending' && card.status !== 'blocked_by_lock')
        throw new Error('内核返回了无效审阅状态');
      if (narrationClipIds) {
        const projected = card.status === 'pending' ? this.applyCard(audio, conditions) : undefined;
        conditions.narration = this.narrationConditions(card, narrationClipIds, projected);
        if (projected)
          assertNarrationAnchorsPreserved(
            this.domain,
            this.repo.work,
            projected,
            new Set(narrationClipIds),
          );
      } else if (draftNarrationTargets(input.commands).size) {
        // 新提案可复用已经登记的旧录音；没有源稿基线的历史待审配音仍须重新生成。
        conditions.narration = null;
      }
      if (
        card.status === 'pending' &&
        !narrationClipIds &&
        (ids.size || exclusiveMainClipId || talkingHead)
      )
        this.applyCard(audio, conditions);
      supersededCard = supersedeTarget
        ? ModificationCardSchema.parse({
            ...supersedeTarget.card,
            status: 'superseded',
            supersededByCardId: card.cardId,
          })
        : undefined;
      const updatedOldMessage =
        supersedeTarget && supersededCard
          ? this.log.withCard(supersedeTarget.message, supersededCard)
          : undefined;
      this.log.add('agent', { kind: 'modification', card }, (message, conversationId) => {
        const hasConditions =
          conditions.narration !== undefined ||
          !!exclusiveMainClipId ||
          !!talkingHead ||
          !!videoVoices ||
          !!htmlTarget;
        const extraMessages = updatedOldMessage ? [updatedOldMessage] : [];
        if (!card.stagingScenePaths.length) {
          if (hasConditions || extraMessages.length > 0) {
            this.repo.index.transaction(() => {
              if (hasConditions) this.repo.index.saveCardConditions(card.cardId, conditions);
              this.repo.saveProposal(card, message, conversationId, extraMessages);
            });
          } else {
            this.repo.saveProposal(card, message, conversationId);
          }
        } else {
          if (hasConditions) this.repo.index.saveCardConditions(card.cardId, conditions);
          try {
            this.repo.saveProposal(card, message, conversationId, extraMessages);
          } catch (error) {
            if (hasConditions) this.repo.index.clearCardConditions(card.cardId);
            throw error;
          }
        }
        // 新旧两张卡已在同一事务落盘：在广播前同步旧卡内存状态，并退出对旧卡的试看。
        if (updatedOldMessage) this.log.applyMessageInMemory(updatedOldMessage);
        if (supersededCard && this.previewId === supersededCard.cardId) this.endPreview();
        saved = true;
      });
    } catch (error) {
      if (!saved) this.removeAudioFiles(created);
      throw error;
    }
    if (supersededCard) this.repo.index.releaseCardFiles([supersededCard]);
    // 创作者显式开启自动接受档位时，仅对无定稿锁冲突的 pending 修改卡走标准接受流水线（仍保留审计卡与撤销栈）。
    if (card.status === 'pending' && !requireReview && this.shouldAutoAccept()) {
      this.review(card.cardId, 'accept');
      return this.log.card(card.cardId).card;
    }
    return card;
  }

  /**
   * 主动撤回未审卡并回收暂存。已接受卡另建待审撤销卡，自动接受档也须人工确认。
   */
  withdraw(cardRef: string, reason: string): ModificationCard {
    if (this.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
    const trimmedReason = reason.trim();
    if (!trimmedReason) throw new Error('撤回原因不能为空');
    const { message, card } = this.resolveOpenCard(cardRef, 'withdraw');
    if (card.status === 'accepted') {
      this.projectUndo(card.cardId);
      const undo = ModificationCardSchema.parse({
        cardId: randomUUID(),
        undoOfCardId: card.cardId,
        undoReason: trimmedReason,
        status: 'pending',
        summary: `撤销 ${formatShortCardId(card.cardId)}：${card.summary}`,
        commands: [],
      });
      this.log.add('agent', { kind: 'modification', card: undo }, (entry, conversationId) =>
        this.repo.saveProposal(undo, entry, conversationId),
      );
      return undo;
    }
    const withdrawn = ModificationCardSchema.parse({
      ...card,
      status: 'withdrawn',
      withdrawnReason: trimmedReason,
    });
    const wasPreview = this.previewId === card.cardId;
    if (wasPreview) this.endPreview();
    try {
      this.log.replace(this.log.withCard(message, withdrawn));
    } catch (error) {
      if (wasPreview) this.previewId = card.cardId;
      throw error;
    }
    this.repo.index.releaseCardFiles([withdrawn]);
    return withdrawn;
  }
  staged(path: string, clipId?: string) {
    const take = {
      id: randomUUID(),
      label: basename(path),
      payload: { kind: 'custom_scene' as const, path, props: {} },
    };
    const track = this.repo.work.tracks.find((t) => t.kind === 'main');
    if (!track) throw new Error('作品缺少主画面轨');
    const end = track.clips.reduce((end, c) => Math.max(end, c.range.endTick), 0);
    const command = clipId
      ? { type: 'add_take', clipId, take }
      : {
          type: 'add_clip',
          trackId: track.id,
          clip: {
            id: randomUUID(),
            title: take.label,
            takes: [take],
            activeTakeId: take.id,
            range: { startTick: end, endTick: end + 60_000 },
          },
        };
    this.propose(
      EditProposalSchema.parse({
        summary: '添加候选画面 ' + take.label,
        commands: [command],
        stagingScenePaths: [path],
      }),
    );
  }
  /** 按同卡内命令顺序试算当前正文和精华版。过期时保留原提示，不把新稿当作基线。 */
  private recheck(card: ModificationCard, audio: ReturnType<WorkEditor['prepareAudio']>) {
    const checked = this.domain.propose(audio.work, audio.proposal);
    for (const item of checked.commandContext ?? []) {
      if (item.baseText !== undefined) assertEditBaseText(card, item.commandIndex, item.baseText);
      if (item.baseCut !== undefined) assertCutBase(card, item.commandIndex, item.baseCut);
    }
    return checked;
  }
  /** 更新锁、变量影响范围和改字提醒；目标已删除或正文过期时保留可拒绝的旧卡，接受时重新校验。 */
  private refreshPending(next: WorkDocument, card: ModificationCard) {
    try {
      const audio = this.prepareAudio(
        next,
        proposalOf(card),
        this.repo.index.cardConditions(card.cardId) ?? {},
      );
      const { status, commandContext, summary } = this.recheck(card, audio);
      if (status !== card.status || !isDeepStrictEqual(commandContext, card.commandContext))
        return { ...card, status, commandContext, summary };
    } catch {
      return card;
    }
    return card;
  }
  /** 同一提交点保存作品、卡状态和会话记录。切换对话后用快捷键也要更新原对话的卡。 */
  private commit(
    next: WorkDocument,
    step: HistoryStep,
    direction: 'edit' | 'undo' | 'redo',
    reviewed?: ModificationCard,
  ) {
    this.domain.resolve(next);
    const updates: ChatMessage[] = [];
    const { cardId, undoOfCardId, conversationId } = step;
    const forward = direction !== 'undo';
    const terminal = new Map<string, 'accepted' | 'undone'>();
    if (cardId) terminal.set(cardId, forward ? 'accepted' : 'undone');
    if (undoOfCardId) terminal.set(undoOfCardId, forward ? 'undone' : 'accepted');
    const active = this.log.state;
    const other =
      terminal.size && conversationId && conversationId !== active.activeConversationId
        ? this.repo.index.messages(conversationId)
        : [];
    for (const message of [...active.messages, ...other]) {
      let dirty = false;
      const items = message.items.map((item) => {
        if (item.kind !== 'modification') return item;
        let card = item.card;
        const status = terminal.get(card.cardId);
        if (reviewed?.cardId === card.cardId) card = reviewed;
        else if (status) card = { ...card, status };
        // 与原卡一同落盘，恢复原卡时也不重新激活已经失效的请求。
        else if (
          card.undoOfCardId &&
          card.status === 'pending' &&
          terminal.get(card.undoOfCardId) === 'undone'
        )
          card = { ...card, status: 'withdrawn', withdrawnReason: '原修改已被撤销' };
        else if (
          !card.undoOfCardId &&
          (card.status === 'pending' || card.status === 'blocked_by_lock')
        )
          card = this.refreshPending(next, card);
        dirty ||= card !== item.card;
        return { kind: 'modification' as const, card };
      });
      if (dirty) updates.push({ ...message, items });
    }
    // 新记录随审阅意图一起恢复。已删除或清空的会话不因快捷键操作被重建。
    const target = undoOfCardId ?? (direction !== 'edit' ? cardId : undefined);
    let notice: { conversationId: string; message: ChatMessage } | undefined;
    if (
      conversationId &&
      target &&
      updates.some((m) =>
        m.items.some((i) => i.kind === 'modification' && i.card.cardId === target),
      )
    ) {
      const label = terminal.get(target) === 'undone' ? '已撤销' : '已恢复';
      const message: ChatMessage = {
        id: randomUUID(),
        role: 'system',
        createdAt: new Date().toISOString(),
        items: [{ kind: 'text', text: label + ' ' + formatShortCardId(target) }],
      };
      notice = { conversationId, message };
    }
    this.repo.save(next, updates, reviewed, notice);
    for (const message of updates) {
      const i = active.messages.findIndex((m) => m.id === message.id);
      if (i >= 0) active.messages[i] = message;
    }
    if (notice && conversationId === active.activeConversationId)
      active.messages.push(notice.message);
    this.undoReasons.clear();
    this.previewId = undefined;
  }
  edit(next: WorkDocument, reviewed?: ModificationCard, undoOfCardId?: string) {
    const before = this.repo.work;
    const step: HistoryStep = {
      work: before,
      conversationId: this.log.state.activeConversationId,
      cardId: reviewed?.cardId,
      undoOfCardId,
      change: reviewed && !undoOfCardId ? cardChange(before, next) : undefined,
    };
    this.commit(next, step, 'edit', reviewed);
    this.undoStack.push(step);
    this.redoStack = [];
    this.changed();
  }
  /** 整批命令先通过内核与定稿锁检查，再确保资源已归档，最后一次提交清单与撤销记录。 */
  command(command: WorkCommand | WorkCommand[], ensureAssets?: () => void) {
    const commands = Array.isArray(command) ? command : [command];
    const next = commands.length
      ? WorkDocumentSchema.parse(this.domain.apply(this.repo.work, commands, { source: 'creator' }))
      : undefined;
    ensureAssets?.();
    if (next) this.edit(next);
  }
  history(action: 'undo' | 'redo') {
    const from = action === 'undo' ? this.undoStack : this.redoStack,
      to = action === 'undo' ? this.redoStack : this.undoStack;
    const next = from.at(-1);
    if (!next) throw new Error('没有可' + (action === 'undo' ? '撤销' : '重做') + '的修改');
    const before = this.repo.work;
    this.commit(next.work, next, action);
    from.pop();
    to.push({ ...next, work: before });
    this.changed();
  }
  tune(id: string, param: string, value: string | number | boolean) {
    const { message, card } = this.log.card(id);
    if (!['pending', 'blocked_by_lock'].includes(card.status)) {
      if (card.status === 'superseded') throw new Error('修改卡已被取代，无法审阅');
      if (card.status === 'withdrawn') throw new Error('修改卡已撤回，无法审阅');
      throw new Error('修改卡已审阅');
    }
    const conditions = this.repo.index.cardConditions(id) ?? {};
    // 调参仍以原卡为准，保留其草稿标识。仅在校验时投影本卡已经持有的原声。
    const projected = conditions.videoVoices
      ? this.prepareAudio(this.repo.work, proposalOf(card), conditions).work
      : this.repo.work;
    const tuned = this.domain.tune(projected, card, param, value);
    // 文件归属是宿主审批的边界，调参不得转移候选文件所有权。
    if (JSON.stringify(tuned.stagingScenePaths) !== JSON.stringify(card.stagingScenePaths))
      throw new Error('调参不能更换暂存候选');
    const owned = new Set(conditions.videoVoices?.map(({ voice }) => voice.id));
    if (
      [...cardAudioIds(tuned)].some(
        (id) => !owned.has(id) && !this.repo.work.assets.some((asset) => asset.id === id),
      )
    )
      throw new Error('调参不能引用暂存音频');
    const audio = this.prepareAudio(this.repo.work, proposalOf(tuned), conditions);
    const { status, commandContext } = this.recheck(card, audio);
    if (status === 'blocked_by_lock' && this.previewId === id) this.previewId = undefined;
    this.log.replace(this.log.withCard(message, { ...tuned, status, commandContext }));
  }
  review(id: string, action: 'preview' | 'end_preview' | 'accept' | 'reject' | 'undo') {
    const { card, message } = this.log.card(id);
    if (action === 'undo') {
      this.edit(this.projectUndo(id), undefined, id);
      return;
    }
    if (action === 'end_preview') {
      if (this.previewId === id) this.previewId = undefined;
      this.changed();
      return;
    }
    if (!['pending', 'blocked_by_lock'].includes(card.status)) {
      if (card.status === 'superseded') throw new Error('修改卡已被取代，无法审阅');
      if (card.status === 'withdrawn') throw new Error('修改卡已撤回，无法审阅');
      throw new Error('修改卡已审阅');
    }
    if (action === 'reject') {
      if (this.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
      if (this.previewId === id) this.endPreview();
      const rejected = { ...card, status: 'rejected' as const };
      this.log.replace(this.log.withCard(message, rejected));
      this.repo.index.releaseCardFiles([rejected]);
      return;
    }
    if (card.undoOfCardId) {
      const restored = this.projectUndo(card.undoOfCardId);
      if (action === 'preview') {
        this.previewId = id;
        this.changed();
      } else {
        this.edit(restored, { ...card, status: 'accepted' }, card.undoOfCardId);
      }
      return;
    }
    const before = this.repo.work;
    const conditions = this.repo.index.cardConditions(card.cardId) ?? {};
    this.verifyConditions(card, conditions);
    const audio = this.prepareAudio(before, proposalOf(card), conditions, action === 'accept');
    const checked = this.recheck(card, audio);
    if (checked.status !== 'pending') {
      const names = variableAffectedClips(checked)
        .filter((c) => c.locked)
        .map((c) => c.title || c.id)
        .join('、');
      throw new Error('定稿锁阻挡了修改' + (names ? '：' + names : ''));
    }
    if (!isDeepStrictEqual(checked.commandContext, card.commandContext))
      throw new Error('待修改的文字或轨道已变化，请重新制卡');
    const next = this.applyCard(audio, conditions);
    this.domain.resolve(next);
    if (action === 'preview') {
      this.repo.verifyCard(card);
      this.previewId = id;
      this.changed();
      return;
    }
    const files = new Set(card.stagingScenePaths);
    for (const track of next.tracks)
      for (const clip of track.clips)
        for (const { payload } of clip.takes) {
          if (payload.kind === 'custom_scene' && files.has(payload.path))
            payload.path = publishedName(payload.path);
        }
    const archives: string[] = [];
    try {
      const registered = new Set(before.assets.map(({ id }) => id));
      const owned = cardAudioIds(card);
      for (const asset of next.assets) {
        if (
          owned.has(asset.id) &&
          !registered.has(asset.id) &&
          isDraftNarrationAsset(asset.id) &&
          asset.location.kind === 'archived' &&
          archiveNarrationDraft(this.repo.directory, asset)
        )
          archives.push(asset.location.path);
      }
      if (audio.staged.size) {
        next.assets = next.assets.map((asset) => {
          const bytes = audio.staged.get(asset.id);
          if (!bytes) return asset;
          const isVoice = asset.location.path.startsWith(VOICE_EXTRACT_PREFIX);
          const path = isVoice
            ? asset.location.path
            : `assets/generated/audio-package-${asset.sha256}.wav`;
          const full = workPath(this.repo.directory, path);
          const stat = lstatSync(full, { throwIfNoEntry: false });
          if (!stat) {
            createFileAtomic(full, bytes);
            archives.push(path);
          } else if (isVoice) {
            this.readExtractFile(path, asset.sha256);
          } else if (
            !stat.isFile() ||
            stat.nlink !== 1 ||
            stat.size !== bytes.length ||
            !readFileSync(full).equals(bytes)
          )
            throw new Error('正式音频归档已被其他内容占用');
          return { ...asset, location: { kind: 'archived', path } };
        });
      }
      this.edit(WorkDocumentSchema.parse(next), {
        ...card,
        ...((conditions.talkingHead || conditions.videoVoices) && {
          commands: audio.proposal.commands,
        }),
        status: 'accepted',
      });
    } catch (error) {
      // 已提交的清单可能只缺索引恢复。保留它引用的原件，未提交时才移除本次新归档。
      if (this.repo.work === before && !this.repo.requiresReopen) this.removeAudioFiles(archives);
      throw error;
    }
    this.repo.index.releaseCardFiles([{ ...card, status: 'accepted' }]);
  }
}
