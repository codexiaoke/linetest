import { z } from 'zod';
import { IdSchema, NormalizedRectSchema } from '../shared/fields.js';
import {
  AspectRatioSchema,
  FrameIndexSchema,
  TickRangeSchema,
  TICKS_PER_SECOND,
} from '../shared/time.js';
import { ModificationCardSchema } from '../work/modification-card.js';

/** 帧图像内容块直接传输 Base64 数据（PNG 或 JPEG），不接受任意本地文件路径。 */
export const FrameImageSchema = z.strictObject({
  mimeType: z.enum(['image/png', 'image/jpeg']),
  data: z.base64().min(1),
});
/** 点选元素、圈选局部或拖选时间后，结构上下文与当前截图可一起进入 ACP prompt。 */
export const CanvasSelectionContextSchema = z
  .strictObject({
    frameIndex: FrameIndexSchema,
    aspectRatio: AspectRatioSchema,
    clipId: IdSchema.optional(),
    elementId: IdSchema.optional(),
    elementLabel: z.string().trim().min(1).max(60).optional(),
    region: NormalizedRectSchema.optional(),
    range: TickRangeSchema.optional(),
    image: FrameImageSchema.optional(),
  })
  .refine((s) => s.elementId === undefined || s.clipId !== undefined, '选中元素必须关联片段');
/** 单轮对话的引用上限，手动添加和时间轴选中项共用。 */
export const MAX_PROMPT_REFERENCES = 12;
export const MAX_PROMPT_ATTACHMENTS = 6;
export const MAX_PROMPT_SKILLS = 4;
/** 输入框随本轮消息发送的临时附件（视觉参考图或参考文稿），不污染正式素材库。 */
export const PromptAttachmentSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('image'),
    name: z.string().trim().min(1).max(160),
    mimeType: z.enum(['image/png', 'image/jpeg']),
    data: z.base64().min(1),
  }),
  z.strictObject({
    kind: z.literal('document'),
    name: z.string().trim().min(1).max(160),
    text: z.string().min(1).max(40_000),
    bytes: z.int().nonnegative().optional(),
  }),
]);
export type PromptAttachment = z.infer<typeof PromptAttachmentSchema>;

/** 历史消息里展示的轻量附件与技能标记，不把整份文档或大图落进聊天日志。 */
export const ChatAttachmentTagSchema = z.strictObject({
  kind: z.enum(['image', 'document']),
  name: z.string().trim().min(1).max(160),
  bytes: z.int().nonnegative().optional(),
});
export type ChatAttachmentTag = z.infer<typeof ChatAttachmentTagSchema>;

export const ChatSkillTagSchema = z.strictObject({
  id: IdSchema,
  label: z.string().trim().min(1).max(80),
});
export type ChatSkillTag = z.infer<typeof ChatSkillTagSchema>;

const reference = z.strictObject({ label: z.string().optional() });
const referenceId = IdSchema.regex(/^[^\r\n\u2028\u2029]+$/u);
/** 只按作品内标识寻址，镜头和转写序号从零开始。发送端可省略标签，宿主始终重新解析。 */
export const PromptReferenceSchema = z.discriminatedUnion('kind', [
  reference.extend({ kind: z.literal('asset'), assetId: referenceId }),
  reference.extend({
    kind: z.literal('shot'),
    assetId: referenceId,
    shotIndex: z.int().nonnegative(),
  }),
  reference.extend({
    kind: z.literal('transcript'),
    assetId: referenceId,
    segmentIndex: z.int().nonnegative(),
  }),
  reference.extend({ kind: z.literal('clip'), clipId: referenceId }),
  reference.extend({ kind: z.literal('range'), range: TickRangeSchema }),
  reference.extend({ kind: z.literal('annotation'), annotationId: referenceId }),
]);
/** 输入草稿与消息记录共用的结构化引用。 */
export type PromptReference = z.infer<typeof PromptReferenceSchema>;
/** 引用身份与显示名无关，同一素材的不同句段、镜头可同时引用。 */
export function promptReferenceKey(ref: PromptReference): string {
  switch (ref.kind) {
    case 'asset':
      return 'asset:' + ref.assetId;
    case 'shot':
      return 'shot:' + ref.assetId + ':' + ref.shotIndex;
    case 'transcript':
      return 'transcript:' + ref.assetId + ':' + ref.segmentIndex;
    case 'clip':
      return 'clip:' + ref.clipId;
    case 'annotation':
      return 'annotation:' + ref.annotationId;
    case 'range':
      return 'range:' + ref.range.startTick + ':' + ref.range.endTick;
  }
}
/** 草稿和历史气泡共用显示规则。传入素材文件名、片段标题、原句或批注正文，按 Unicode 码点截字。 */
export function promptReferenceLabel(ref: PromptReference, text: string): string {
  const line = text.replace(/[\r\n\u2028\u2029]+/gu, ' ');
  switch (ref.kind) {
    case 'shot':
      return line + ' · 镜头 ' + (ref.shotIndex + 1);
    case 'transcript': {
      const chars = Array.from(line);
      return '“' + chars.slice(0, 20).join('') + (chars.length > 20 ? '…' : '') + '”';
    }
    case 'annotation':
      return '批注：' + Array.from(line).slice(0, 20).join('');
    case 'range':
      return (
        (ref.range.startTick / TICKS_PER_SECOND).toFixed(1) +
        '–' +
        (ref.range.endTick / TICKS_PER_SECOND).toFixed(1) +
        ' 秒'
      );
    case 'clip':
      return line || '未命名片段';
    case 'asset':
      return line;
  }
}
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
/** 对话内一卡多选表单的单条问题字段（用于一轮收齐风格、画幅、精剪强度等偏好）。 */
export const UserRequestFormFieldSchema = z.strictObject({
  id: IdSchema,
  label: z.string().trim().min(1).max(32),
  options: z.array(z.string().trim().min(1).max(40)).min(2).max(6),
  multi: z.boolean().optional(),
});
export type UserRequestFormField = z.infer<typeof UserRequestFormFieldSchema>;

/** 导演工具和持久化请求卡共用的字段。云端同意逐项回传引用，不能超过单轮引用上限。 */
export const UserRequestFields = {
  reason: z.string().trim().min(1).max(200),
  accept: z.array(z.enum(['video', 'audio', 'image'])).min(1),
  assetIds: z
    .array(referenceId)
    .min(1)
    .max(MAX_PROMPT_REFERENCES)
    .refine((ids) => new Set(ids).size === ids.length, '请勿重复指定同一素材'),
  script: z.string().max(2000).optional(),
  fields: z
    .array(UserRequestFormFieldSchema)
    .min(1)
    .max(4)
    .refine((list) => new Set(list.map((f) => f.id)).size === list.length, '表单字段 ID 不能重复'),
};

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
    z.strictObject({
      type: z.literal('form'),
      fields: UserRequestFields.fields,
      accept: UserRequestFields.accept.optional(),
      multiple: z.boolean().optional(),
    }),
  ]),
  status: z.enum(['pending', 'done', 'declined']),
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

/** 右栏保留当前连接状态、会话消息、多会话列表与可切换配置；失败原因可在空态中呈现。 */
export const AcpSessionSchema = z.strictObject({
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
  /** 当前是否存在进行中的对话生成回合，供界面展示停止按钮并阻断并发发送。 */
  prompting: z.boolean().default(false),
  /** 当前激活的本地对话 ID。 */
  activeConversationId: IdSchema.optional(),
  /** 当前作品下的历史对话列表（按最近更新时间倒序）。 */
  conversations: z.array(SessionSummarySchema).default([]),
});
/** 发送给主进程的多模态选区。 */
export type CanvasSelectionContext = z.infer<typeof CanvasSelectionContextSchema>;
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

/** 随选区发送或由离屏抽帧返回的 PNG 图像。 */
export type FrameImage = z.infer<typeof FrameImageSchema>;
