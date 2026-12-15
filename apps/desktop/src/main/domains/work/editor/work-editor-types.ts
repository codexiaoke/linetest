import type {
  EditProposal,
  ModificationCard,
  SpeechProfile,
  TickRange,
  WorkDocument,
} from '@linetest/contracts';
import type { PreviewAudioResolver } from '../../../infra/editor-ports.js';
import type { WorkDomainPort } from '../../../infra/ports.js';
import type { HistoryStep } from '../cards/card-history.js';
import type { ProposalBase } from '../cards/card-plans.js';
import type { SessionLog } from '../storage/session-log.js';
import type { CardConditions, VideoVoice } from '../storage/work-index-db.js';
import type { ReviewAudio, WorkRepository } from '../storage/work-repository.js';

export type { PreviewAudioResolver };

/** 把替换卡标记保留在生成片段的身份中，整行审阅条件遗失时仍能拒绝危险的旧卡。 */
export const TALKING_HEAD_REPLACEMENT_PREFIX = 'talking-head-replace-';

export const STALE_NARRATION = '旁白原稿或时间轴已变更，请重新生成配音修改卡';
export const STALE_REPLACEMENT = '原片或后续片段已变更，请重新生成精剪卡';
export const UNDO_CARD_MESSAGE = '撤销卡不能再撤销，如需恢复原修改请让用户用撤销快捷键或重新制卡';

export const TERMINAL_STATUS_LABELS = {
  accepted: '已接受',
  undone: '已撤销',
  rejected: '已拒绝',
  superseded: '已被取代',
  withdrawn: '已撤回',
} as const;

export interface WorkEditorOptions {
  readonly repo: WorkRepository;
  readonly log: SessionLog;
  readonly domain: WorkDomainPort;
  readonly changed: () => void;
  readonly shouldAutoAccept?: (() => boolean) | undefined;
  readonly speechProfile?: ((profileId?: string) => SpeechProfile | undefined) | undefined;
}

/** 过渡位置参数签名：待跨层调用方（workbench-controller 等）迁至 WorkEditorOptions 后移除。 */
export type WorkEditorLegacyArgs = [
  repo: WorkRepository,
  log: SessionLog,
  domain: WorkDomainPort,
  changed: () => void,
  shouldAutoAccept?: () => boolean,
  speechProfile?: (profileId?: string) => SpeechProfile | undefined,
];

export function normalizeWorkEditorOptions(args: [WorkEditorOptions] | WorkEditorLegacyArgs): {
  readonly repo: WorkRepository;
  readonly log: SessionLog;
  readonly domain: WorkDomainPort;
  readonly changed: () => void;
  readonly shouldAutoAccept: () => boolean;
  readonly speechProfile?: ((profileId?: string) => SpeechProfile | undefined) | undefined;
} {
  if (args.length === 1) {
    const [opts] = args;
    return {
      repo: opts.repo,
      log: opts.log,
      domain: opts.domain,
      changed: opts.changed,
      shouldAutoAccept: opts.shouldAutoAccept ?? (() => false),
      speechProfile: opts.speechProfile,
    };
  }
  const [repo, log, domain, changed, shouldAutoAccept, speechProfile] = args;
  return {
    repo,
    log,
    domain,
    changed,
    shouldAutoAccept: shouldAutoAccept ?? (() => false),
    speechProfile,
  };
}

export type PreviewTarget = { cardId: string; planId?: never } | { planId: string; cardId?: never };

export interface PreviewState {
  target: PreviewTarget;
  work: WorkDocument;
  stagedSources: ReadonlyMap<string, string>;
}

export interface PreparedAudio {
  readonly work: WorkDocument;
  readonly proposal: EditProposal;
  readonly clips: Set<string>;
  readonly staged: Map<string, Buffer>;
}

export interface PreparedAcceptance {
  readonly work: WorkDocument;
  readonly step: HistoryStep;
  readonly accepted: ModificationCard;
  readonly staged: Map<string, Buffer>;
  readonly card: ModificationCard;
}

export interface ProposeCardInputOptions {
  requireReview?: boolean;
  base?: ProposalBase | undefined;
  plan?: string | undefined;
  audioDrafts?: ReadonlyMap<string, Buffer>;
  narrationClipIds?: readonly string[];
  generation?: NonNullable<CardConditions['narration']>['generation'];
  talkingHead?: CardConditions['talkingHead'];
  videoVoices?: VideoVoice[];
  htmlTarget?: CardConditions['htmlTarget'];
  exclusiveMainClipId?: string;
  supersedesCardId?: string | undefined;
}

export interface CommitWorkInput {
  readonly next: WorkDocument;
  readonly step: HistoryStep;
  readonly direction: 'edit' | 'undo' | 'redo';
  readonly reviewed?: readonly ModificationCard[] | undefined;
  readonly audio?: ReviewAudio | undefined;
}

/** 内部只读/状态宿主接口，供拆分的编辑器协作模块读取与更新 WorkEditor 状态。 */
export interface EditorRuntime {
  readonly repo: WorkRepository;
  readonly log: SessionLog;
  readonly domain: WorkDomainPort;
  readonly changed: () => void;
  readonly shouldAutoAccept: () => boolean;
  readonly speechProfile?: ((profileId?: string) => SpeechProfile | undefined) | undefined;
  readonly undoStack: HistoryStep[];
  redoStack: HistoryStep[];
  readonly undoReasons: Map<string, string | undefined>;
  readonly workVersions: WeakMap<WorkDocument, string>;
  preview: PreviewState | undefined;
  endPreview(): void;
  endAffectedPreview(card: ModificationCard): void;
}

export function proposalOf(card: ModificationCard): EditProposal {
  return {
    summary: card.summary,
    commands: card.commands,
    tunableParams: card.tunableParams,
    stagingScenePaths: card.stagingScenePaths,
  };
}

export function sameRange(a: TickRange, b: TickRange): boolean {
  return a.startTick === b.startTick && a.endTick === b.endTick;
}
