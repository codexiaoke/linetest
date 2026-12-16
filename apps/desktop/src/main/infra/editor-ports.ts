import type {
  EditProposal,
  ModificationCard,
  PronunciationRule,
  RecognitionTranscript,
  SpeechRecognitionLanguage,
  SpeechRecognitionSummary,
  WorkCommand,
  WorkDocument,
} from '@linetest/contracts';
import type { RecognitionAudioInput } from './media/speech-recognition-wav.js';
import type { WorkDomainPort } from './ports.js';

/** 仅供带声小样混音。返回本卡校验过的暂存相对路径，正式素材仍走原登记。 */
export type PreviewAudioResolver = (assetId: string) => string | undefined;

/** 供配音卡片记录生成条件基线的精简结构，避免 speech 子域反向依赖 work 子域。 */
export interface NarrationGenerationBaseline {
  dictionaryHash: string;
  usesWorkDictionary: boolean;
  profileId?: string | undefined;
  voiceOverrideHash?: string | undefined;
  speedOverride?: number | undefined;
  emotionOverride?: string | undefined;
  pitchOverride?: number | undefined;
  clipOverridesHash?: string | undefined;
  settingsHash: string;
}

/** 提案基线端口：跨子域工具只需读取基线作品并核对是否过期或受锁阻挡。 */
export interface ProposalBasePort {
  readonly accepted: WorkDocument;
  readonly work: WorkDocument;
  readonly plan: ModificationCard['plan'];
  assertCurrent(): void;
  /** 外部合成、识别和抽音不能使用定稿锁阻挡的假设状态。 */
  assertCanGenerate(): void;
}

export interface ProposeCardOptions<TBase extends ProposalBasePort = ProposalBasePort> {
  requireReview?: boolean;
  base?: TBase | undefined;
  plan?: string | undefined;
  audioDrafts?: ReadonlyMap<string, Buffer>;
  narrationClipIds?: readonly string[];
  generation?: NarrationGenerationBaseline;
  supersedesCardId?: string | undefined;
}

/** 只读作品编辑器端口：供 media 代理、构图选位等子域读取当前作品与试看投影。 */
export interface WorkEditorReadPort {
  readonly repo: {
    readonly work: WorkDocument;
    readonly directory: string;
    readonly requiresReopen: boolean;
  };
  readonly domain: WorkDomainPort;
  view():
    | { readonly work: WorkDocument; readonly status: 'base' }
    | {
        readonly work: WorkDocument;
        readonly status: 'preview';
        readonly cardId?: string | undefined;
        readonly planId?: string | undefined;
      };
}

/** 可提交基础命令的编辑器端口：供 capture 与 voice-extract 子域执行受控归档写入。 */
export interface WorkEditorCommandPort extends WorkEditorReadPort {
  command(command: WorkCommand | WorkCommand[], ensureAssets?: () => void): unknown;
}

/** 支持生成修改卡的编辑器端口：供 speech 批量配音通过泛型保留具体基线类型。 */
export interface WorkEditorProposalPort<
  TBase extends ProposalBasePort = ProposalBasePort,
> extends WorkEditorCommandPort {
  resolveOpenCard(cardRef: string, action: 'supersede' | 'withdraw'): unknown;
  proposalBase(options?: {
    plan?: string | undefined;
    supersedesCardId?: string | undefined;
  }): TBase;
  propose(value: EditProposal, options?: ProposeCardOptions<TBase>): ModificationCard;
}

/** 语音识别服务端口：供 media 分析队列读取识别状态与执行转写，避免 media 反向依赖 speech。 */
export interface SpeechRecognizerPort {
  summary(): SpeechRecognitionSummary;
  transcribe(
    audio: RecognitionAudioInput,
    options?: {
      language?: SpeechRecognitionLanguage;
      pronunciationDict?: readonly PronunciationRule[] | undefined;
    },
    signal?: AbortSignal,
  ): Promise<RecognitionTranscript>;
}
