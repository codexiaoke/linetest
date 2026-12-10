import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { basename } from 'node:path';
import {
  EditProposalSchema,
  formatShortCardId,
  ModificationCardSchema,
  WorkDocumentSchema,
  type AssetRecord,
  type ChatMessage,
  type EditProposal,
  type ModificationCard,
  type TickRange,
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
} from './tts-service.js';
import { narrationPcm } from './wav.js';
import {
  audioPackageDraftId,
  cardAudioIds,
  isDraftNarrationAsset,
  pendingAudioPath,
  type CardConditions,
} from './work-index-db.js';
import { WorkRepository } from './work-repository.js';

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
const terminalStatusLabels: Record<'accepted' | 'rejected' | 'superseded' | 'withdrawn', string> = {
  accepted: '已接受',
  rejected: '已拒绝',
  superseded: '已被取代',
  withdrawn: '已撤回',
};

/** 正式作品、单卡投影和撤销栈都归宿主；任何磁盘失败先回滚文件转正，再向调用方抛错。 */
export class WorkEditor {
  private undoStack: WorkDocument[] = [];
  private redoStack: WorkDocument[] = [];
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
    const work = this.projectCard(card);
    const stagedSources: ReadonlyMap<string, string> = new Map(
      this.repo
        .verifyCard(card)
        .map((file) => [file.name, readReviewedSource(this.repo.directory, file).toString('utf8')]),
    );
    return { work, stagedSources };
  }

  /**
   * 校验被取代或被撤回的修改卡必须属于当前作品的当前活跃会话，且仍处于未决待审状态。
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
   * 校验模板插入目标轨道与时间区间：
   * - 允许主画面轨（main）或叠加轨（overlay），拒绝音频/人声/标记轨；
   * - 主画面轨使用解析后的半开区间防重叠（投影与接受时均检查最新状态）；
   * - 叠加轨沿用该轨常规插入规则，允许与主画面轨及其他片段叠放。
   */
  assertTemplateSlot(
    trackId: string,
    range: TickRange,
    work = this.repo.work,
    templateClipId?: string,
  ) {
    const track = work.tracks.find(({ id }) => id === trackId);
    if (!track || (track.kind !== 'main' && track.kind !== 'overlay'))
      throw new Error('模板须插入主画面轨或叠加轨');
    if (
      track.kind === 'main' &&
      this.domain
        .resolve(work)
        .clips.some(
          (clip) =>
            clip.trackId === trackId &&
            clip.clipId !== templateClipId &&
            clip.range.startTick < range.endTick &&
            range.startTick < clip.range.endTick,
        )
    )
      throw new Error('模板目标区间已占用，请选择主画面轨上的空位，或传 clipId 原位替换已有片段');
  }

  /** 每个音频包装卡拥有独立暂存文件。投影按最新清单去重并保留原资产的授权状态。 */
  private prepareAudio(work: WorkDocument, proposal: EditProposal) {
    const clips = new Set<string>();
    const staged = new Map<string, Buffer>();
    if (![...cardAudioIds(proposal)].some((id) => audioPackageDraftId.test(id)))
      return { work, proposal, clips, staged };
    const assets = [...work.assets];
    const ids = new Map<string, string>();
    const commands = proposal.commands.map((command) => {
      if (command.type !== 'add_clip') return command;
      const takes = command.clip.takes.map((take) => {
        if (take.payload.kind !== 'media') return take;
        const draftId = take.payload.assetId;
        const digest = audioPackageDraftId.exec(draftId)?.[1];
        const path = pendingAudioPath(draftId);
        if (!digest || !path) return take;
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
      work: staged.size ? { ...work, assets } : work,
      proposal: { ...proposal, commands },
      clips,
      staged,
    };
  }

  private projectCard(
    card: ModificationCard,
    conditions = this.repo.index.cardConditions(card.cardId) ?? {},
  ) {
    this.verifyConditions(card, conditions);
    const audio = this.prepareAudio(this.repo.work, proposalOf(card));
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
      const template = this.domain
        .resolve(work)
        .clips.find(({ clipId }) => clipId === conditions.exclusiveMainClipId);
      if (!template) throw new Error('模板片段不在目标轨道');
      this.assertTemplateSlot(template.trackId, template.range, work, template.clipId);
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
          throw new Error('音频轨道已被占用，请重新生成音频包装');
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
      exclusiveMainClipId,
      supersedesCardId,
    }: {
      requireReview?: boolean;
      audioDrafts?: ReadonlyMap<string, Buffer>;
      narrationClipIds?: readonly string[];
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
        if (isDraftNarrationAsset(id))
          mkdirSync(workPath(this.repo.directory, '.linetest/pending-audio'), {
            recursive: true,
            mode: 0o700,
          });
        createFileAtomic(workPath(this.repo.directory, path), bytes);
        created.push(path);
      }
      const audio = this.prepareAudio(this.repo.work, input);
      card = ModificationCardSchema.parse({
        ...this.domain.propose(audio.work, audio.proposal),
        commands: input.commands,
        ...(supersedeTarget ? { supersedesCardId: supersedeTarget.card.cardId } : {}),
      });
      if (card.status !== 'pending' && card.status !== 'blocked_by_lock')
        throw new Error('内核返回了无效审阅状态');
      const conditions: CardConditions = { exclusiveMainClipId };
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
      if (card.status === 'pending' && !narrationClipIds && (ids.size || exclusiveMainClipId))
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
        const hasConditions = conditions.narration !== undefined || !!exclusiveMainClipId;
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
   * 主动撤回当前会话中尚未审阅的待审修改卡并记录原因。
   * 撤回只令旧卡失效、退出试看并回收其暂存文件，绝不触碰正式作品或撤销栈。
   */
  withdraw(cardRef: string, reason: string): ModificationCard {
    if (this.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
    const trimmedReason = reason.trim();
    if (!trimmedReason) throw new Error('撤回原因不能为空');
    const { message, card } = this.resolveOpenCard(cardRef, 'withdraw');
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
  private commit(next: WorkDocument, reviewed?: ModificationCard) {
    this.domain.resolve(next);
    const updates: ChatMessage[] = [];
    for (const message of this.log.state.messages) {
      let dirty = false;
      const items = message.items.map((item) => {
        if (
          item.kind !== 'modification' ||
          !['pending', 'blocked_by_lock'].includes(item.card.status)
        )
          return item;
        let card = item.card;
        if (reviewed?.cardId === card.cardId) card = reviewed;
        else {
          // 目标被删除的旧卡仍可拒绝，接受时必须针对最新作品重新校验。
          try {
            const audio = this.prepareAudio(next, proposalOf(card));
            const status = this.domain.propose(audio.work, audio.proposal).status;
            if (status !== card.status) card = { ...card, status };
          } catch {
            return item;
          }
        }
        dirty ||= card !== item.card;
        return { kind: 'modification' as const, card };
      });
      if (dirty) updates.push({ ...message, items });
    }
    this.repo.save(next, updates, reviewed);
    for (const message of updates) {
      const i = this.log.state.messages.findIndex((m) => m.id === message.id);
      this.log.state.messages[i] = message;
    }
    this.previewId = undefined;
  }
  edit(next: WorkDocument, reviewed?: ModificationCard) {
    const before = this.repo.work;
    this.commit(next, reviewed);
    this.undoStack.push(before);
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
    this.commit(next);
    from.pop();
    to.push(before);
    this.changed();
  }
  tune(id: string, param: string, value: string | number | boolean) {
    const { message, card } = this.log.card(id);
    if (!['pending', 'blocked_by_lock'].includes(card.status)) {
      if (card.status === 'superseded') throw new Error('修改卡已被取代，无法审阅');
      if (card.status === 'withdrawn') throw new Error('修改卡已撤回，无法审阅');
      throw new Error('修改卡已审阅');
    }
    const tuned = this.domain.tune(this.repo.work, card, param, value);
    // 文件归属是宿主审批的边界，调参不得转移候选文件所有权。
    if (JSON.stringify(tuned.stagingScenePaths) !== JSON.stringify(card.stagingScenePaths))
      throw new Error('调参不能更换暂存候选');
    if (
      [...cardAudioIds(tuned)].some((id) => !this.repo.work.assets.some((asset) => asset.id === id))
    )
      throw new Error('调参不能引用暂存音频');
    const status = this.domain.propose(this.repo.work, proposalOf(tuned)).status;
    if (status === 'blocked_by_lock' && this.previewId === id) this.previewId = undefined;
    this.log.replace(this.log.withCard(message, { ...tuned, status }));
  }
  review(id: string, action: 'preview' | 'end_preview' | 'accept' | 'reject') {
    const { card, message } = this.log.card(id);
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
    const before = this.repo.work;
    const conditions = this.repo.index.cardConditions(card.cardId) ?? {};
    this.verifyConditions(card, conditions);
    const audio = this.prepareAudio(before, proposalOf(card));
    if (this.domain.propose(audio.work, audio.proposal).status !== 'pending')
      throw new Error('定稿锁阻挡了修改');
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
          const path = `assets/generated/audio-package-${asset.sha256}.wav`;
          const full = workPath(this.repo.directory, path);
          const stat = lstatSync(full, { throwIfNoEntry: false });
          if (!stat) {
            createFileAtomic(full, bytes);
            archives.push(path);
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
      this.edit(WorkDocumentSchema.parse(next), { ...card, status: 'accepted' });
    } catch (error) {
      // 已提交的清单可能只缺索引恢复。保留它引用的原件，未提交时才移除本次新归档。
      if (this.repo.work === before && !this.repo.requiresReopen) this.removeAudioFiles(archives);
      throw error;
    }
    this.repo.index.releaseCardFiles([{ ...card, status: 'accepted' }]);
  }
}
