import { z } from 'zod';
import { IdSchema } from '../../shared/fields.js';

/** 子智能体只读作品检查工具白名单：不开放修改卡、写入或递归委派。 */
export const SUBAGENT_READ_ONLY_VIDEO_TOOLS = [
  'inspect_work',
  'inspect_media',
  'preview_canvas',
] as const;

export type SubagentReadOnlyVideoToolName = (typeof SUBAGENT_READ_ONLY_VIDEO_TOOLS)[number];

/** 主智能体委派给子智能体的角色标签，用于界面提示与子智能体职责聚焦。 */
export const SubagentRoleSchema = z.enum(['review', 'research', 'design', 'script', 'general']);
export type SubagentRole = z.infer<typeof SubagentRoleSchema>;

/** 单个可委派的子智能体目标摘要，屏蔽密钥、地址与本机路径。 */
export const OrchestratorAgentTargetSchema = z.strictObject({
  target: IdSchema,
  channel: z.enum(['builtin', 'acp']),
  agentId: IdSchema,
  label: z.string().min(1),
  provider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  models: z
    .array(
      z.strictObject({
        id: IdSchema,
        label: z.string().min(1),
      }),
    )
    .optional(),
  available: z.boolean(),
  note: z.string().min(1).optional(),
});
export type OrchestratorAgentTarget = z.infer<typeof OrchestratorAgentTargetSchema>;

/** 委派任务及状态查询统一返回契约。 */
export const DelegatedTaskReceiptSchema = z.strictObject({
  taskId: IdSchema,
  threadId: IdSchema,
  title: z.string().min(1),
  target: IdSchema,
  label: z.string().min(1),
  status: z.enum(['running', 'completed', 'failed', 'interrupted']),
  summary: z.string().nullable(),
  progress: z.string().optional(),
  waitTimedOut: z.boolean().optional(),
  next: z.string().optional(),
});
export type DelegatedTaskReceipt = z.infer<typeof DelegatedTaskReceiptSchema>;

/** 列出当前可用于 delegate_task 的全部内置模型与外部 ACP 通道。 */
export const orchestratorCapabilitiesTool = {
  description:
    '查询当前可委派的全部子智能体目标（已配置的内置模型与已安装的外部 ACP 通道）。首次委派前先调用一次，可用 search 按名称、厂商或型号过滤。',
  input: z.strictObject({
    search: z.string().trim().min(1).max(120).optional(),
  }),
  output: z.strictObject({
    currentAgent: z
      .strictObject({
        agentId: IdSchema,
        label: z.string().min(1),
        model: z.string().min(1).optional(),
      })
      .nullable(),
    targets: z.array(OrchestratorAgentTargetSchema),
    childTools: z.array(z.string().min(1)),
  }),
};

/** 由主导演主动拉起具备只读作品检查能力的子智能体。 */
export const delegateTaskTool = {
  description:
    '委派一个子智能体执行评审、审片、写稿、构思或并行调研任务。子智能体没有主对话历史，只会收到你写的 task，但具备只读作品检查工具（inspect_work / inspect_media / preview_canvas）可直接查看作品和画面。默认 mode="async"（完成后自动唤醒主导演，可同时并行派发多个，禁止轮询）；如果本轮就要直接拿到结论，可传 mode="wait"。传 continueTaskId 可向已有子智能体追问。',
  input: z.strictObject({
    task: z.string().trim().min(1).max(64000),
    target: z.string().trim().min(1).max(200).optional(),
    model: z.string().trim().min(1).max(200).optional(),
    title: z.string().trim().min(1).max(120).optional(),
    role: SubagentRoleSchema.optional(),
    mode: z.enum(['async', 'wait']).optional(),
    timeoutMs: z.number().int().min(1000).max(120000).optional(),
    continueTaskId: IdSchema.optional(),
  }),
  output: DelegatedTaskReceiptSchema,
};

/** 读取已委派子智能体的状态与最终结果，读取终态后标记为已送达。 */
export const taskStatusTool = {
  description:
    '读取你发起的单个子智能体任务状态与结果。运行中的异步任务完成后会自动唤醒本对话，不要循环轮询此工具。',
  input: z.strictObject({
    taskId: IdSchema,
  }),
  output: DelegatedTaskReceiptSchema,
};

/** 停止正在运行的子智能体；已结束的任务保留其结果。 */
export const taskCancelTool = {
  description: '停止一个由你发起且仍在运行的子智能体任务。已结束的任务保留原有结果。',
  input: z.strictObject({
    taskId: IdSchema,
    reason: z.string().trim().max(500).optional(),
  }),
  output: z.strictObject({
    taskId: IdSchema,
    status: z.enum(['cancel_requested', 'completed', 'failed', 'interrupted']),
  }),
};
