import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  EditProposalSchema,
  WorkDocumentSchema,
  formatShortCardId,
  type AssetRecord,
  type EditProposal,
  type ModificationCard,
  type SpeechProfile,
  type TickRange,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import type { WorkDomainPort } from '../../../infra/ports.js';
import { cardChange, type HistoryStep } from '../cards/card-history.js';
import type { ProposalBase } from '../cards/card-plans.js';
import type { SessionLog } from '../storage/session-log.js';
import { cardAudioIds, pendingAudioPath, voiceExtractDraftId } from '../storage/work-index-db.js';
import type { WorkRepository } from '../storage/work-repository.js';
import {
  acceptCardBatch,
  checkCardForReview,
  commitWorkDocument,
  refreshAllPlans,
  reviseSingleCard,
} from './card-commit.js';
import { assertSceneSlotAvailable, type SceneSlotOptions } from './card-conditions.js';
import {
  buildPreviewProjection,
  buildProposalBase,
  resolveEditorView,
  selectPreviewCards,
} from './card-projection.js';
import { executePropose } from './card-propose.js';
import { executeTune, executeWithdraw } from './card-tune-withdraw.js';
import { readExtractFile, reusableVideoVoice } from './pending-audio.js';
import {
  assertCardReviewable,
  assertReviewCommandsAllowed,
  buildReviewSession,
  computeReviewVersion,
  projectSessionUndo,
  resolveOpenCardEntry,
  verifyReviewVersion,
} from './review-guard.js';
import {
  TALKING_HEAD_REPLACEMENT_PREFIX,
  normalizeWorkEditorOptions,
  type EditorRuntime,
  type PreviewAudioResolver,
  type PreviewState,
  type ProposeCardInputOptions,
  type WorkEditorLegacyArgs,
  type WorkEditorOptions,
} from './work-editor-types.js';

export {
  TALKING_HEAD_REPLACEMENT_PREFIX,
  type PreviewAudioResolver,
  type WorkEditorLegacyArgs,
  type WorkEditorOptions,
};

/** 正式作品、单卡投影和撤销栈都归宿主；任何磁盘失败先回滚文件转正，再向调用方抛错。 */
export class WorkEditor {
  readonly repo: WorkRepository;
  readonly log: SessionLog;
  readonly domain: WorkDomainPort;
  private readonly changed: () => void;
  private readonly shouldAutoAccept: () => boolean;
  private readonly speechProfile?: ((profileId?: string) => SpeechProfile | undefined) | undefined;
  private readonly undoStack: HistoryStep[] = [];
  private redoStack: HistoryStep[] = [];
  private readonly undoReasons = new Map<string, string | undefined>();
  // 仓库每次提交（包括撤销、重做）都生成新作品对象。同 ID 重建、同内容重开也不沿用旧版本。
  private readonly workVersions = new WeakMap<WorkDocument, string>();
  private preview: PreviewState | undefined;
  private cachedView?: {
    preview: PreviewState | undefined;
    value: ReturnType<typeof resolveEditorView>;
  };

  constructor(...args: [WorkEditorOptions] | WorkEditorLegacyArgs) {
    const opts = normalizeWorkEditorOptions(args);
    this.repo = opts.repo;
    this.log = opts.log;
    this.domain = opts.domain;
    this.changed = opts.changed;
    this.shouldAutoAccept = opts.shouldAutoAccept;
    this.speechProfile = opts.speechProfile;
  }

  private runtime(changed = this.changed): EditorRuntime {
    const editor = () => this;
    // 使用访问器桥接可替换字段，确保拆分模块写回 redoStack / preview 时与实例状态同步。
    return {
      repo: this.repo,
      log: this.log,
      domain: this.domain,
      changed,
      shouldAutoAccept: this.shouldAutoAccept,
      speechProfile: this.speechProfile,
      undoStack: this.undoStack,
      get redoStack() {
        return editor().redoStack;
      },
      set redoStack(value: HistoryStep[]) {
        editor().redoStack = value;
      },
      undoReasons: this.undoReasons,
      workVersions: this.workVersions,
      get preview() {
        return editor().preview;
      },
      set preview(value: PreviewState | undefined) {
        editor().preview = value;
      },
      endPreview: () => this.clearPreview(),
      endAffectedPreview: (card: ModificationCard) => this.endAffectedPreview(card),
    };
  }

  get undoCount() {
    return this.undoStack.length;
  }
  get redoCount() {
    return this.redoStack.length;
  }

  /** 仅在工作台快照上投影撤销资格。作品变更后失效，流式对话广播期间复用检查结果。 */
  reviewSession() {
    return buildReviewSession(this.runtime());
  }

  /** 切换或清除会话前，先释放当前会话的试看。 */
  endPreview() {
    if (!this.preview) return;
    this.clearPreview();
    this.changed();
  }

  /** 制卡和提交中途不能广播尚未同步完的卡状态，由外层操作统一通知。 */
  private clearPreview() {
    this.preview = undefined;
  }

  /** 试看只读进入时核验过的同一份暂存字节；没有归属的暂存路径不得退回磁盘读取。 */
  previewSource(path: string) {
    if (!path.startsWith('scenes/.staging/')) return;
    const source = this.preview?.stagedSources.get(path);
    if (source === undefined) throw new Error('暂存画面不属于当前试看');
    return source;
  }

  /** 方案成员一旦变化，原有的试看及音频读取权限同时失效。 */
  private endAffectedPreview(card: ModificationCard) {
    if (!this.preview) return;
    if (
      this.preview.target.cardId === card.cardId ||
      (card.plan &&
        (this.preview.target.planId === card.plan.id ||
          (this.preview.target.cardId &&
            this.log.card(this.preview.target.cardId).card.plan?.id === card.plan.id)))
    )
      this.clearPreview();
  }

  /** 调参会在同一试看中替换投影，必须同时比较试看身份和实际展示的作品引用。 */
  view() {
    const work = this.preview?.work ?? this.repo.work;
    const cached = this.cachedView;
    if (cached && cached.preview === this.preview && cached.value.work === work)
      return cached.value;
    const value = resolveEditorView(this, this.preview);
    this.cachedView = { preview: this.preview, value };
    return value;
  }

  /** 单卡抽帧只包含实际依赖的未决前卡，独立于工作台当前试看。 */
  previewCard(cardId: string) {
    return this.previewProjection({ cardId });
  }

  /** 只给本次实际投影的卡开放暂存源码和音频。异步编码读取时再次检查卡的归属与状态。 */
  previewProjection(target: { cardId?: string | undefined; planId?: string | undefined }) {
    return buildPreviewProjection(this.runtime(), target);
  }

  resolveOpenCard(cardRef: string, action: 'supersede' | 'withdraw') {
    return resolveOpenCardEntry(this.repo, this.log, cardRef, action);
  }

  assertSceneSlot(
    trackId: string,
    range: TickRange,
    work = this.repo.work,
    options: SceneSlotOptions = {},
  ) {
    assertSceneSlotAvailable(this.domain, work, { trackId, range }, options);
  }

  /** 只有当前正在试看的卡可读取自己的暂存原声，不能凭猜测的草稿 ID 读取其他卡。 */
  readPreviewVoice(id: string) {
    const path = pendingAudioPath(id);
    if (!voiceExtractDraftId.test(id) || !path || !this.preview)
      throw new Error('原声修改卡未在试看');
    const cards = selectPreviewCards(this.runtime(), this.preview.target);
    if (!cards.some((card) => card.status === 'pending' && cardAudioIds(card).has(id)))
      throw new Error('原声不属于当前试看卡');
    return readExtractFile(this.repo.directory, path, id.slice(-64));
  }

  /** 不同处理版本仅在 WAV 指纹相同时共用归档。 */
  reusableVideoVoice(video: AssetRecord, enhanced = false) {
    return reusableVideoVoice(this.repo, video, enhanced);
  }

  proposalBase(options?: {
    plan?: string | undefined;
    supersedesCardId?: string | undefined;
  }): ProposalBase {
    return buildProposalBase(this.runtime(), options);
  }

  propose(value: EditProposal, options?: ProposeCardInputOptions) {
    return this.log.notifyAfterProposal(
      (changed) => executePropose(this.runtime(changed), value, options),
      this.changed,
    );
  }

  withdraw(cardRef: string, reason: string): ModificationCard {
    return executeWithdraw(this.runtime(), cardRef, reason);
  }

  refreshPlans() {
    refreshAllPlans(this.runtime());
  }

  staged(path: string, clipId?: string) {
    const take = {
      id: randomUUID(),
      label: basename(path),
      payload: { kind: 'custom_scene' as const, path, props: {} },
    };
    const track = this.repo.work.tracks.find((t) => t.kind === 'main');
    if (!track) throw new Error('作品缺少主画面轨');
    const end = track.clips.reduce((acc, c) => Math.max(acc, c.range.endTick), 0);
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

  edit(next: WorkDocument, reviewed?: ModificationCard, undoOfCardId?: string) {
    const before = this.repo.work;
    const step: HistoryStep = {
      work: before,
      conversationId: this.log.state.activeConversationId,
      cardId: reviewed?.cardId,
      undoOfCardId,
      change: reviewed && !undoOfCardId ? cardChange(before, next) : undefined,
    };
    commitWorkDocument(this.runtime(), {
      next,
      step,
      direction: 'edit',
      reviewed: reviewed ? [reviewed] : [],
    });
    this.undoStack.push(step);
    this.redoStack = [];
    this.changed();
  }

  reviewCommands(commands: WorkCommand[]) {
    assertReviewCommandsAllowed(this.repo.work, commands);
    this.command(commands);
  }

  /** 宿主内部入口。整批命令先通过内核与定稿锁检查，再确保资源已归档，最后一次提交清单与撤销记录。 */
  command(command: WorkCommand | WorkCommand[], ensureAssets?: () => void) {
    const commands = Array.isArray(command) ? command : [command];
    const next = commands.length
      ? WorkDocumentSchema.parse(this.domain.apply(this.repo.work, commands, { source: 'creator' }))
      : undefined;
    ensureAssets?.();
    if (next) this.edit(next);
  }

  history(action: 'undo' | 'redo') {
    const from = action === 'undo' ? this.undoStack : this.redoStack;
    const to = action === 'undo' ? this.redoStack : this.undoStack;
    const next = from.at(-1);
    if (!next) throw new Error('没有可' + (action === 'undo' ? '撤销' : '重做') + '的修改');
    const before = this.repo.work;
    commitWorkDocument(this.runtime(), { next: next.work, step: next, direction: action });
    from.pop();
    to.push({ ...next, work: before });
    this.changed();
  }

  tune(id: string, param: string, value: string | number | boolean) {
    executeTune(this.runtime(), id, param, value);
  }

  /** 一次 IPC 只处理用户在快照中实际看到的整组卡，拒绝处理期间新追加或取代的卡。 */
  reviewPlan(
    planId: string,
    action: 'preview' | 'end_preview' | 'accept',
    cardIds?: readonly string[],
    reviewVersion?: string,
  ) {
    if (action === 'end_preview') {
      if (this.preview?.target.planId === planId) this.clearPreview();
      this.changed();
      return;
    }
    const host = this.runtime();
    const cards = selectPreviewCards(host, { planId });
    const currentIds = cards.map((c) => c.cardId);
    if (!isDeepStrictEqual(currentIds, cardIds)) throw new Error('整片方案已变化，请重新审阅');
    if (action === 'accept') {
      if (reviewVersion !== computeReviewVersion(host, cards))
        throw new Error('整片方案或作品已变化，请重新审阅');
      return acceptCardBatch(host, cards);
    }
    const { work, stagedSources } = buildPreviewProjection(host, { planId });
    this.preview = { target: { planId }, work, stagedSources };
    this.changed();
  }

  review(
    id: string,
    action: 'preview' | 'end_preview' | 'accept' | 'reject' | 'undo',
    reviewVersion?: string,
    acceptedBefore: readonly string[] = [],
  ) {
    const host = this.runtime();
    const { card } = this.log.card(id);
    if (action === 'undo') return this.edit(projectSessionUndo(host, id), undefined, id);
    if (action === 'end_preview') {
      if (this.preview?.target.cardId === id) this.clearPreview();
      this.changed();
      return;
    }
    assertCardReviewable(card);
    if (action === 'accept' && reviewVersion !== undefined)
      verifyReviewVersion(host, { card, version: reviewVersion, acceptedBefore });
    if (action === 'reject') return reviseSingleCard(host, { ...card, status: 'rejected' });
    if (card.undoOfCardId) {
      const restored = projectSessionUndo(host, card.undoOfCardId);
      if (action === 'preview') {
        this.preview = { target: { cardId: id }, work: restored, stagedSources: new Map() };
        this.changed();
      } else {
        const accepted: ModificationCard = { ...card, status: 'accepted', autoAccepted: false };
        this.edit(restored, accepted, card.undoOfCardId);
      }
      return;
    }
    if (action === 'preview') {
      if (!card.plan) checkCardForReview(host, this.repo.work, card, false);
      const { work, stagedSources } = buildPreviewProjection(host, { cardId: id });
      this.preview = { target: { cardId: id }, work, stagedSources };
      this.changed();
      return;
    }
    const missing = card.plan?.dependsOn.find(
      (dep) => this.log.card(dep).card.status !== 'accepted',
    );
    if (missing) throw new Error('需先接受 ' + formatShortCardId(missing));
    acceptCardBatch(host, [card]);
  }
}
