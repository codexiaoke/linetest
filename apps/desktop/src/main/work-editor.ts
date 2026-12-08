import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import {
  EditProposalSchema,
  ModificationCardSchema,
  WorkDocumentSchema,
  type ChatMessage,
  type EditProposal,
  type ModificationCard,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { publishedName } from './scene-files.js';
import type { WorkDomainPort } from './ports.js';
import { SessionLog } from './session-log.js';
import { WorkRepository } from './work-repository.js';

function proposalOf(card: ModificationCard): EditProposal {
  return {
    summary: card.summary,
    commands: card.commands,
    tunableParams: card.tunableParams,
    stagingScenePaths: card.stagingScenePaths,
  };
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
      const work = this.domain.apply(base, card.commands, { source: 'agent' });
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
  propose(value: EditProposal, { requireReview = false } = {}) {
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
    const card = ModificationCardSchema.parse(this.domain.propose(this.repo.work, input));
    if (card.status !== 'pending' && card.status !== 'blocked_by_lock')
      throw new Error('内核返回了无效审阅状态');
    this.log.add('agent', { kind: 'modification', card }, (message, conversationId) =>
      this.repo.saveProposal(card, message, conversationId),
    );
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
            const status = this.domain.propose(next, proposalOf(card)).status;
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
      this.changed();
      return;
    }
    if (this.domain.propose(this.repo.work, proposalOf(card)).status !== 'pending')
      throw new Error('定稿锁阻挡了修改');
    const next = this.domain.apply(this.repo.work, card.commands, { source: 'agent' });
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
    this.edit(WorkDocumentSchema.parse(next), { ...card, status: 'accepted' });
  }
}
