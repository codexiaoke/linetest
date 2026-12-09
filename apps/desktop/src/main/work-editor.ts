import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, rmSync } from 'node:fs';
import { basename } from 'node:path';
import {
  EditProposalSchema,
  ModificationCardSchema,
  WorkDocumentSchema,
  type AssetRecord,
  type ChatMessage,
  type EditProposal,
  type ModificationCard,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { workPath } from './acp-policy.js';
import { createFileAtomic } from './atomic-fs.js';
import { publishedName, sha256 } from './scene-files.js';
import type { WorkDomainPort } from './ports.js';
import { SessionLog } from './session-log.js';
import { narrationPcm } from './wav.js';
import { WorkRepository } from './work-repository.js';

function proposalOf(card: ModificationCard): EditProposal {
  return {
    summary: card.summary,
    commands: card.commands,
    tunableParams: card.tunableParams,
    stagingScenePaths: card.stagingScenePaths,
  };
}

const audioDraftId = /^audio-package-draft-[a-f0-9-]{36}-([a-f0-9]{64})$/u;
const audioDraftPath = (id: string) => `assets/generated/${id}.wav`;

function audioDraftIds(proposal: EditProposal) {
  return new Set(
    proposal.commands.flatMap((command) =>
      command.type === 'add_clip' || command.type === 'add_take'
        ? (command.type === 'add_clip' ? command.clip.takes : [command.take]).flatMap(
            ({ payload }) =>
              payload.kind === 'media' && audioDraftId.test(payload.assetId)
                ? [payload.assetId]
                : [],
          )
        : [],
    ),
  );
}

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
  /** 只为指定卡生成内存投影，保持工作台当前的试看状态。 */
  previewCard(cardId: string) {
    const { card } = this.log.card(cardId);
    if (card.status !== 'pending') throw new Error('只能抽取未受定稿锁阻挡的待审修改卡');
    this.repo.verifyCard(card);
    return this.projectCard(card);
  }

  /** 每个音频包装卡拥有独立暂存文件。投影按最新清单去重并保留原资产的授权状态。 */
  private prepareAudio(work: WorkDocument, proposal: EditProposal) {
    const clips = new Set<string>();
    const staged = new Map<string, Buffer>();
    if (!audioDraftIds(proposal).size) return { work, proposal, clips, staged };
    const assets = [...work.assets];
    const ids = new Map<string, string>();
    const commands = proposal.commands.map((command) => {
      if (command.type !== 'add_clip') return command;
      const takes = command.clip.takes.map((take) => {
        if (take.payload.kind !== 'media') return take;
        const draftId = take.payload.assetId;
        const digest = audioDraftId.exec(draftId)?.[1];
        if (!digest) return take;
        clips.add(command.clip.id);
        let assetId = ids.get(draftId);
        if (!assetId) {
          const path = audioDraftPath(draftId);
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
    audio = this.prepareAudio(this.repo.work, proposalOf(card)),
  ) {
    const work = this.domain.apply(audio.work, audio.proposal.commands, { source: 'agent' });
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
        console.error('清理音频包装文件失败', error);
      }
    }
  }

  propose(
    value: EditProposal,
    {
      requireReview = false,
      audioDrafts = new Map<string, Buffer>(),
    }: { requireReview?: boolean; audioDrafts?: ReadonlyMap<string, Buffer> } = {},
  ) {
    const input = EditProposalSchema.parse(value);
    for (const path of input.stagingScenePaths) {
      if (
        this.log.state.messages.some((m) =>
          m.items.some(
            (i) =>
              i.kind === 'modification' &&
              ['pending', 'blocked_by_lock'].includes(i.card.status) &&
              i.card.stagingScenePaths.includes(path),
          ),
        )
      )
        throw new Error('暂存文件已关联待审卡');
    }
    const ids = audioDraftIds(input);
    if (ids.size !== audioDrafts.size || [...ids].some((id) => !audioDrafts.has(id)))
      throw new Error('只能使用本次音频包装生成的暂存素材');
    const created: string[] = [];
    let saved = false;
    let card: ModificationCard;
    try {
      for (const [id, bytes] of audioDrafts) {
        const path = audioDraftPath(id);
        createFileAtomic(workPath(this.repo.directory, path), bytes);
        created.push(path);
      }
      const audio = this.prepareAudio(this.repo.work, input);
      card = ModificationCardSchema.parse({
        ...this.domain.propose(audio.work, audio.proposal),
        commands: input.commands,
      });
      if (card.status !== 'pending' && card.status !== 'blocked_by_lock')
        throw new Error('内核返回了无效审阅状态');
      if (card.status === 'pending' && ids.size) this.projectCard(card, audio);
      this.log.add('agent', { kind: 'modification', card }, (message, conversationId) => {
        this.repo.saveProposal(card, message, conversationId);
        saved = true;
      });
    } catch (error) {
      if (!saved) this.removeAudioFiles(created);
      throw error;
    }
    // 创作者显式开启自动接受档位时，仅对无定稿锁冲突的 pending 修改卡走标准接受流水线（仍保留审计卡与撤销栈）。
    if (card.status === 'pending' && !requireReview && this.shouldAutoAccept()) {
      this.review(card.cardId, 'accept');
      return this.log.card(card.cardId).card;
    }
    return card;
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
    if (!['pending', 'blocked_by_lock'].includes(card.status)) throw new Error('修改卡已审阅');
    const tuned = this.domain.tune(this.repo.work, card, param, value);
    // 文件归属是宿主审批的边界，调参不得转移候选文件所有权。
    if (JSON.stringify(tuned.stagingScenePaths) !== JSON.stringify(card.stagingScenePaths))
      throw new Error('调参不能更换暂存候选');
    if (audioDraftIds(proposalOf(tuned)).size) throw new Error('调参不能引用暂存音频');
    const status = this.domain.propose(this.repo.work, proposalOf(tuned)).status;
    if (status === 'blocked_by_lock' && this.previewId === id) this.previewId = undefined;
    this.log.replace(this.log.withCard(message, { ...tuned, status }));
  }
  review(id: string, action: 'preview' | 'end_preview' | 'accept' | 'reject') {
    const { card } = this.log.card(id);
    if (action === 'end_preview') {
      if (this.previewId === id) this.previewId = undefined;
      this.changed();
      return;
    }
    if (!['pending', 'blocked_by_lock'].includes(card.status)) throw new Error('修改卡已审阅');
    if (action === 'reject') {
      this.commit(this.repo.work, { ...card, status: 'rejected' });
      this.removeAudioFiles([...audioDraftIds(proposalOf(card))].map(audioDraftPath));
      this.changed();
      return;
    }
    const before = this.repo.work;
    const audio = this.prepareAudio(before, proposalOf(card));
    if (this.domain.propose(audio.work, audio.proposal).status !== 'pending')
      throw new Error('定稿锁阻挡了修改');
    const next = this.projectCard(card, audio);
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
    this.removeAudioFiles([...audioDraftIds(proposalOf(card))].map(audioDraftPath));
  }
}
