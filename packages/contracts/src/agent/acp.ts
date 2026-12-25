import { z } from 'zod';
import { IdSchema } from '../shared/fields.js';
import {
  ChatAttachmentTagSchema,
  ChatSkillTagSchema,
  MAX_PROMPT_ATTACHMENTS,
  MAX_PROMPT_REFERENCES,
  MAX_PROMPT_SKILLS,
  PromptReferenceSchema,
  UserRequestFields,
} from './prompt.js';
import { ModificationCardSchema } from '../work/modification-card.js';

export * from './prompt.js';

/** 智能体声明的选项标识需原样回传，界面只显示标签。 */
const option = z.strictObject({ id: IdSchema, label: IdSchema });
const options = z
  .array(option)
  .min(1)
  .refine((items) => new Set(items.map((item) => item.id)).size === items.length);
/** 权限确认展示当前请求，可选项来自挂起的 ACP 会话。 */
export const PermissionCardSchema = z
  .strictObject({
    kind: z.literal('permission'),
    requestId: IdSchema,
    // 老会话只有文字描述。工具类型和调用 ID 只用于展示与关联工作记录。
    toolKind: z.string().optional(),
    toolCallId: IdSchema.optional(),
    description: IdSchema,
    // 仅供展示的脱敏摘要。不保存原始参数、文件内容，也不参与授权决策。
    details: z
      .strictObject({
        title: IdSchema.optional(),
        command: IdSchema.optional(),
        cwd: IdSchema.optional(),
        paths: z.array(IdSchema),
      })
      .optional(),
    options,
    response: z.discriminatedUnion('status', [
      z.strictObject({ status: z.literal('pending') }),
      z.strictObject({ status: z.literal('cancelled') }),
      z.strictObject({ status: z.literal('answered'), optionId: IdSchema }),
    ]),
  })
  .refine((card) => {
    const response = card.response;
    return response.status !== 'answered' || card.options.some((o) => o.id === response.optionId);
  }, '权限回答必须来自该请求的选项');
/** 澄清表单的字段按类型展示文本输入或单选、多选控件。 */
export const ClarificationCardSchema = z.strictObject({
  kind: z.literal('clarification'),
  requestId: IdSchema,
  prompt: IdSchema,
  fields: z
    .array(
      z.discriminatedUnion('kind', [
        z.strictObject({
          kind: z.literal('text'),
          id: IdSchema,
          label: IdSchema,
          required: z.boolean(),
        }),
        z.strictObject({
          kind: z.literal('single_choice'),
          id: IdSchema,
          label: IdSchema,
          required: z.boolean(),
          options,
        }),
        z.strictObject({
          kind: z.literal('multiple_choice'),
          id: IdSchema,
          label: IdSchema,
          required: z.boolean(),
          options,
        }),
      ]),
    )
    .min(1)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length),
  status: z.enum(['pending', 'answered', 'cancelled']),
  // 旧卡只有状态。新卡仅保留选中的标签，补充文本不进入历史。
  selectedLabels: z.array(IdSchema).optional(),
});
/** 只有用户能完成的操作。请求随聊天记录保存，回合结束后仍可回答。 */
export const UserRequestCardSchema = z.strictObject({
  kind: z.literal('user_request'),
  requestId: IdSchema,
  reason: UserRequestFields.reason,
  request: z.discriminatedUnion('type', [
    z.strictObject({
      type: z.literal('pick_files'),
      accept: UserRequestFields.accept,
      multiple: z.boolean(),
    }),
    z.strictObject({ type: z.literal('transcribe_consent'), assetIds: UserRequestFields.assetIds }),
    z.strictObject({ type: z.literal('record_voice'), script: UserRequestFields.script }),
    z.strictObject({ type: z.literal('confirm'), purpose: UserRequestFields.purpose }),
    z.strictObject({
      type: z.literal('form'),
      fields: UserRequestFields.fields,
      accept: UserRequestFields.accept.optional(),
      multiple: z.boolean().optional(),
    }),
  ]),
  // 文字回复和新版确认卡都能让旧按钮失效，只有明确批准才记为 done。
  status: z.enum(['pending', 'done', 'declined', 'replied', 'superseded']),
  resultAssetIds: z.array(IdSchema).optional(),
  resultAnswers: z.record(z.string(), z.array(z.string())).optional(),
});
/** 作品会话中的用户请求与处理结果。 */
export type UserRequestCard = z.infer<typeof UserRequestCardSchema>;

/** 模型、思考深度等由会话提供，选择值必须属于当前选项。 */
export const SessionConfigItemSchema = z
  .strictObject({
    kind: z.literal('session_config'),
    id: IdSchema,
    label: IdSchema,
    options,
    value: IdSchema,
  })
  .refine((item) => item.options.some((o) => o.id === item.value), '会话配置当前值不在可选项中');
/** 工具调用执行状态，覆盖 ACP `tool_call` 与 `tool_call_update` 的完整生命周期。 */
export const ToolCallStatusSchema = z.enum(['pending', 'in_progress', 'completed', 'failed']);
/** 工具调用记录：在工作日志中以单行活动项展示，点击可展开输入与输出详情。 */
export const ToolCallItemSchema = z.strictObject({
  kind: z.literal('tool_call'),
  toolCallId: IdSchema,
  title: z.string(),
  name: z.string().optional(),
  toolKind: z.string().optional(),
  status: ToolCallStatusSchema,
  inputText: z.string().optional(),
  outputText: z.string().optional(),
  locations: z.array(z.string()).optional(),
  startedAt: z.string().optional(),
  completedAt: z.string().optional(),
});
/** 计划清单单条步骤及其执行状态。 */
export const PlanEntryItemSchema = z.strictObject({
  content: z.string(),
  status: z.enum(['pending', 'in_progress', 'completed', 'cancelled']),
});
/** ACP 下发的任务计划快照，随后续 `plan` 更新原地刷新。 */
export const PlanItemSchema = z.strictObject({
  kind: z.literal('plan'),
  entries: z.array(PlanEntryItemSchema),
  updatedAt: z.string().optional(),
});
/** 消息按到达顺序携带增量文本、思考、工具调用、计划及可内联交互的内容。 */
export const ChatItemSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), text: z.string(), createdAt: z.string().optional() }),
  z.strictObject({
    kind: z.literal('thought'),
    text: z.string(),
    createdAt: z.string().optional(),
  }),
  ToolCallItemSchema,
  PlanItemSchema,
  z.strictObject({ kind: z.literal('modification'), card: ModificationCardSchema }),
  PermissionCardSchema,
  ClarificationCardSchema,
  UserRequestCardSchema,
  SessionConfigItemSchema,
]);
/** 异步委派任务完成时自动唤醒主导演的标记，界面不作为普通用户气泡渲染。 */
export const SubagentWakeMetaSchema = z.strictObject({
  taskIds: z.array(IdSchema).min(1),
  summary: z.string().optional(),
});
export type SubagentWakeMeta = z.infer<typeof SubagentWakeMetaSchema>;

/** 会话中的一条有序消息，允许尚在流式填充的内容；可选时间戳与回合标记向后兼容旧库。 */
export const ChatMessageSchema = z.strictObject({
  id: IdSchema,
  role: z.enum(['user', 'agent', 'system']),
  items: z.array(ChatItemSchema),
  references: z
    .array(
      PromptReferenceSchema.refine(
        (ref) => ref.label !== undefined,
        '历史引用必须包含宿主解析的标签',
      ),
    )
    .max(MAX_PROMPT_REFERENCES)
    .optional(),
  skills: z.array(ChatSkillTagSchema).max(MAX_PROMPT_SKILLS).optional(),
  attachments: z.array(ChatAttachmentTagSchema).max(MAX_PROMPT_ATTACHMENTS).optional(),
  subagentWake: SubagentWakeMetaSchema.optional(),
  createdAt: z.string().optional(),
  completedAt: z.string().optional(),
  turnId: IdSchema.optional(),
  status: z.enum(['running', 'completed', 'interrupted', 'failed']).optional(),
});
/** 单条可切换的对话会话摘要。 */
export const SessionSummarySchema = z.strictObject({
  id: IdSchema,
  title: z.string(),
  updatedAt: z.string(),
  messageCount: z.int().nonnegative(),
  agentId: IdSchema.optional(),
});
/** ACP 外部智能体通过 `available_commands_update` 声明的原生技能与斜杠指令。 */
export const AcpAvailableCommandSchema = z.strictObject({
  name: z.string().trim().min(1),
  description: z.string().default(''),
  inputHint: z.string().optional(),
});
export type AcpAvailableCommand = z.infer<typeof AcpAvailableCommandSchema>;

/** 上下文使用率按实际值保留，超出模型窗口时可大于 1。各计数均以 token 为单位。 */
export const DirectorUsageStatsSchema = z.strictObject({
  inputTokens: z.int().nonnegative(),
  outputTokens: z.int().nonnegative(),
  cacheReadTokens: z.int().nonnegative(),
  cacheWriteTokens: z.int().nonnegative(),
  contextTokens: z.int().nonnegative(),
  contextWindow: z.int().positive(),
  contextUsedRatio: z.number().nonnegative(),
  /** 内置导演当前模型对应的自动压缩触发占比（0–1），供界面对齐预警与提示。 */
  compactAtRatio: z.number().positive().max(1).optional(),
  providerId: IdSchema.optional(),
  modelId: IdSchema.optional(),
});
/** 内置导演最近上报的用量，外部 ACP 通道可不提供。 */
export type DirectorUsageStats = z.infer<typeof DirectorUsageStatsSchema>;

/** 当前对话中尚未发送的输入摘要。只允许展示字段，附件、截图和引用内容留在主进程。 */
export const QueuedPromptSummarySchema = z.strictObject({
  id: IdSchema,
  text: z.string(),
  hasAttachments: z.boolean(),
  skillCount: z.int().nonnegative().max(MAX_PROMPT_SKILLS),
  /** 只表达内容能否转为插话，仍需当前回合正在生成。 */
  textOnly: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type QueuedPromptSummary = z.infer<typeof QueuedPromptSummarySchema>;

/** 子智能体工作日志条目：保留思考过程与只读工具调用轨迹，供侧栏展开审阅。 */
export const SubagentActivityItemSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('thought'),
    text: z.string(),
    createdAt: z.string().optional(),
  }),
  ToolCallItemSchema,
]);
export type SubagentActivityItem = z.infer<typeof SubagentActivityItemSchema>;

/** 主导演委派的子智能体回合记录。anchor 指向发起时的消息，子智能体拥有独立工具与流式进度。 */
export const AssistantTaskSchema = z.strictObject({
  id: IdSchema,
  label: IdSchema,
  title: z.string().optional(),
  role: z.string().optional(),
  origin: z.enum(['delegated', 'user']).optional(),
  parentTurnId: IdSchema.optional(),
  // 旧版单次任务缺少目标凭据以外的模型标识，只可回看，不能凭显示名猜测接收方。
  threadId: IdSchema.optional(),
  target: IdSchema.optional(),
  agentId: IdSchema.optional(),
  startedAt: z.number().int().nonnegative().optional(),
  finishedAt: z.number().int().nonnegative().optional(),
  task: IdSchema,
  anchor: IdSchema.nullable(),
  status: z.enum(['running', 'completed', 'interrupted', 'failed']),
  progress: z.string().optional(),
  result: z.string(),
  items: z.array(SubagentActivityItemSchema).optional(),
});
export type AssistantTask = z.infer<typeof AssistantTaskSchema>;

/** 右栏保留当前连接状态、会话消息、多会话列表与可切换配置；失败原因可在空态中呈现。 */
export const AcpSessionSchema = z.strictObject({
  assistantTasks: z.array(AssistantTaskSchema).optional(),
  connection: z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('disconnected') }),
    z.strictObject({ status: z.literal('connecting') }),
    z.strictObject({
      status: z.literal('ready'),
      sessionId: IdSchema,
      /** 实际握手通道。旧快照可缺省，自动模式不能从启动偏好推断此值。 */
      agentId: IdSchema.optional(),
    }),
    z.strictObject({ status: z.literal('failed'), message: IdSchema }),
  ]),
  messages: z.array(ChatMessageSchema),
  configOptions: z.array(SessionConfigItemSchema),
  /** 当前已连接 ACP 智能体上报的可用技能与斜杠命令（如 Codex `$skill` / Claude `/skill`）。 */
  availableCommands: z.array(AcpAvailableCommandSchema).optional(),
  usage: DirectorUsageStatsSchema.optional(),
  /** 本回合仍在等待导演接收的插话数，不含排队等待新回合的消息。 */
  queuedSteerCount: z.int().nonnegative().optional(),
  /** 按将要发送的顺序排列，旧快照缺省为空。 */
  queuedPrompts: z.array(QueuedPromptSummarySchema).default([]).optional(),
  /** 停止或失败后暂停，手动发送普通消息时恢复。 */
  queuePaused: z.boolean().default(false).optional(),
  /** 当前浏览的对话正在生成时优先指向它，否则可指向后台对话。 */
  runningConversationId: IdSchema.optional(),
  /** 当前作品中所有正在生成的对话 ID，供多对话并行时逐条标注状态并保护删除入口。 */
  runningConversationIds: z.array(IdSchema).optional(),
  /** 仅描述当前浏览的对话，切到空闲对话时不沿用后台回合的停止按钮。 */
  prompting: z.boolean().default(false),
  /** 当前激活的本地对话 ID。 */
  activeConversationId: IdSchema.optional(),
  /** 当前作品下的历史对话列表（按最近更新时间倒序）。 */
  conversations: z.array(SessionSummarySchema).default([]),
});
/** 对话流的一条消息。 */
export type ChatMessage = z.infer<typeof ChatMessageSchema>;
/** 接收快照时使用的 ACP 会话视图。 */
export type AcpSession = z.infer<typeof AcpSessionSchema>;
/** 单条对话会话列表摘要。 */
export type SessionSummary = z.infer<typeof SessionSummarySchema>;

/** 在消息内按顺序展示的文本、思考、工具调用、计划或交互卡。 */
export type ChatItem = z.infer<typeof ChatItemSchema>;
/** 单次 ACP 工具调用的持久化展示记录。 */
export type ToolCallItem = z.infer<typeof ToolCallItemSchema>;
/** ACP 计划清单条目。 */
export type PlanItem = z.infer<typeof PlanItemSchema>;

/** 挂起的权限请求及其确认状态。 */
export type PermissionCard = z.infer<typeof PermissionCardSchema>;

/** 需要创作者补充信息的结构化表单。 */
export type ClarificationCard = z.infer<typeof ClarificationCardSchema>;

/** 会话提供的单项可选配置。 */
export type SessionConfigItem = z.infer<typeof SessionConfigItemSchema>;
