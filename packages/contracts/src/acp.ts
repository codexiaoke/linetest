import { z } from 'zod';
import { IdSchema, NormalizedRectSchema } from './fields.js';
import { AspectRatioSchema, FrameIndexSchema, TickRangeSchema } from './time.js';
import { ModificationCardSchema } from './commands.js';

/** PNG 内容块直接传输当前帧的 Base64 数据，不接受任意本地文件路径。 */
export const FrameImageSchema = z.strictObject({
  mimeType: z.literal('image/png'),
  data: z.base64().min(1),
});
/** 点选元素、圈选局部或拖选时间后，结构上下文与当前截图可一起进入 ACP prompt。 */
export const CanvasSelectionContextSchema = z
  .strictObject({
    frameIndex: FrameIndexSchema,
    aspectRatio: AspectRatioSchema,
    clipId: IdSchema.optional(),
    elementId: IdSchema.optional(),
    region: NormalizedRectSchema.optional(),
    range: TickRangeSchema.optional(),
    image: FrameImageSchema.optional(),
  })
  .refine((s) => s.elementId === undefined || s.clipId !== undefined, '选中元素必须关联片段');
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
    description: IdSchema,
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
});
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
/** 消息按到达顺序携带增量文本、思考及可内联交互的内容。 */
export const ChatItemSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), text: z.string() }),
  z.strictObject({ kind: z.literal('thought'), text: z.string() }),
  z.strictObject({ kind: z.literal('modification'), card: ModificationCardSchema }),
  PermissionCardSchema,
  ClarificationCardSchema,
  SessionConfigItemSchema,
]);
/** 会话中的一条有序消息，允许尚在流式填充的内容。 */
export const ChatMessageSchema = z.strictObject({
  id: IdSchema,
  role: z.enum(['user', 'agent', 'system']),
  items: z.array(ChatItemSchema),
});
/** 右栏保留当前连接状态、会话消息与可切换配置；失败原因可在空态中呈现。 */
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
  /** 当前是否存在进行中的对话生成回合，供界面展示停止按钮并阻断并发发送。 */
  prompting: z.boolean().default(false),
});
/** 发送给主进程的多模态选区。 */
export type CanvasSelectionContext = z.infer<typeof CanvasSelectionContextSchema>;
/** 对话流的一条消息。 */
export type ChatMessage = z.infer<typeof ChatMessageSchema>;
/** 接收快照时使用的 ACP 会话视图。 */
export type AcpSession = z.infer<typeof AcpSessionSchema>;

/** 在消息内按顺序展示的文本、思考或交互卡。 */
export type ChatItem = z.infer<typeof ChatItemSchema>;

/** 挂起的权限请求及其确认状态。 */
export type PermissionCard = z.infer<typeof PermissionCardSchema>;

/** 需要创作者补充信息的结构化表单。 */
export type ClarificationCard = z.infer<typeof ClarificationCardSchema>;

/** 会话提供的单项可选配置。 */
export type SessionConfigItem = z.infer<typeof SessionConfigItemSchema>;

/** 随选区发送或由离屏抽帧返回的 PNG 图像。 */
export type FrameImage = z.infer<typeof FrameImageSchema>;
