import type {
  AgentPermissionMode,
  CreativeGuide,
  BuiltinDirectorToolName,
  PromptReference,
  SessionConfigItem,
  SubagentWakeMeta,
  VideoToolName,
  VoiceNoteTarget,
  WebResearchConfig,
} from '@linetest/contracts';
import type { AgentToolDefinition } from '@linetest/plugin-sdk';
import type { AgentTranscriptRecord, SessionLog } from '../../domains/work/index.js';
import type { AcpPromptOptions } from '../acp/acp-stream-utils.js';
import type { PromptQueue } from '../session/prompt-queue.js';
import type { DirectorSkillsLoader } from '../session/skills-loader.js';

/** 外部 ACP 和内置导演消费相同的工作台选区、引用和附件。 */
export type DirectorPromptOptions = AcpPromptOptions;
export interface DirectorRuntime {
  warmup(): Promise<void>;
  /** 仅暴露当前对话的内存队列，切换视图不能改变已启动回合的目标。 */
  readonly promptQueue: PromptQueue | undefined;
  prompt(text: string, options?: DirectorPromptOptions, queuedId?: string): Promise<void>;
  /** 已在聊天记录中的排队引导保留原消息 ID，普通插话才新增消息。 */
  steer?(text: string, steerMessageId?: string): Promise<void>;
  cancelPrompt(): Promise<void>;
  compactSession?(): Promise<void>;
  configure(id: string, value: string): Promise<void>;
  respondPermission(id: string, option: string | null): void;
  respondClarification?(id: string, answers: Record<string, string | string[]> | null): void;
  replyToUserRequest(text: string, references: PromptReference[]): void;
  /** 异步子智能体结算后唤醒发起对话的主导演继续综合汇报；会话已切换或关闭时返回 false。 */
  wakeFromSubagents?(conversationId: string, text: string, meta: SubagentWakeMeta): boolean;
  close(failure?: Error): Promise<void>;
}

/** 实现端须把制卡、引用解析绑定到发起对话。锁、路径、插件授权与事务仍由作品宿主裁决。 */
export interface DirectorWorkPort {
  readonly workDirectory: string;
  readonly log: SessionLog;
  readonly skills: Pick<DirectorSkillsLoader, 'prompt' | 'readSkill' | 'getState'>;
  getActiveConversationId(): string | undefined;
  getPermissionMode(): AgentPermissionMode;
  getWebResearchConfig(): WebResearchConfig;
  isDisclosureAccepted(): boolean;
  /** 仅含时间轴、定稿锁和待审卡的稳定摘要，不能带播放头或当前时钟。 */
  getWorkStateDigest(): string;
  creativeGuide?(): CreativeGuide | undefined;
  readTranscript(conversationId: string): AgentTranscriptRecord | undefined;
  saveTranscript(record: AgentTranscriptRecord): void;
  deleteTranscript(conversationId: string): void;
  resolveTurnReferences(
    references: PromptReference[],
    text: string,
    target?: VoiceNoteTarget,
    conversationId?: string,
  ): { references: PromptReference[]; text: string };
  executeVideoTool(
    name: VideoToolName,
    input: unknown,
    signal: AbortSignal,
    conversationId: string,
  ): Promise<unknown>;
  executeWebTool?(
    name: Exclude<BuiltinDirectorToolName, 'update_plan'>,
    input: unknown,
    signal: AbortSignal,
  ): Promise<unknown>;
  listPluginTools(): readonly AgentToolDefinition[];
  executePluginTool?(
    name: string,
    input: unknown,
    signal: AbortSignal,
    conversationId: string,
  ): Promise<unknown>;
  redactExtraSecrets?(text: string): string;
  onConfigs?(options: SessionConfigItem[]): void;
  hasPendingBlockingClarification?(conversationId: string): boolean;
  respondPermission?(id: string, option: string | null): void;
  respondClarification?(id: string, answers: Record<string, string | string[]> | null): void;
}
