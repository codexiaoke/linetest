import { z } from 'zod';
import { AcpSessionSchema, CanvasSelectionContextSchema } from './acp.js';
import { WorkCommandSchema } from './commands.js';
import { UiThemeSchema } from './config.js';
import { IdSchema } from './fields.js';
import { FrameIndexSchema, TickRangeSchema } from './time.js';
import { ProjectedWorkSchema, WorkDocumentSchema } from './work.js';

/** 后台任务按状态携带进度、结果或失败原因；导出任务保留对应作品快照身份。 */
export const JobRecordSchema = z.strictObject({
  id: IdSchema,
  kind: z.enum(['ingest', 'prepare', 'generate', 'inspect_frames', 'export']),
  title: IdSchema,
  snapshotId: IdSchema.optional(),
  state: z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('queued') }),
    z.strictObject({ status: z.literal('running'), progress: z.number().min(0).max(1) }),
    z.strictObject({ status: z.literal('completed'), outputPath: IdSchema.optional() }),
    z.strictObject({ status: z.literal('failed'), message: IdSchema }),
    z.strictObject({ status: z.literal('cancelled') }),
  ]),
});
/** 主进程展开的绝对刻度与左闭右开帧区间；失去语义目标的引用保留给创作者复核。 */
export const ResolvedTimelineSchema = z.strictObject({
  clips: z.array(
    z
      .strictObject({
        clipId: IdSchema,
        trackId: IdSchema,
        range: TickRangeSchema,
        startFrame: FrameIndexSchema,
        endFrame: FrameIndexSchema,
      })
      .refine((clip) => clip.endFrame >= clip.startFrame, '结束帧早于开始帧'),
  ),
  unresolved: z.array(
    z.strictObject({ clipId: IdSchema, targetClipId: IdSchema, cueId: IdSchema }),
  ),
});
type ReadonlyTree<T> = T extends object ? { readonly [K in keyof T]: ReadonlyTree<T[K]> } : T;
/** 对解析出的 JSON 副本递归冻结，使嵌套轨道、消息及原语参数也只能读取。 */
function freezeTree<T>(value: T): ReadonlyTree<T>;
function freezeTree(value: unknown): unknown {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) freezeTree(item);
    Object.freeze(value);
  }
  return value;
}
/** 空工作台、正式作品与单卡试看互斥；解析后的时间轴始终对应当前展示的作品。 */
export const WorkbenchSnapshotSchema = z
  .strictObject({
    view: z.discriminatedUnion('status', [
      z.strictObject({ status: z.literal('empty') }),
      z.strictObject({
        status: z.literal('base'),
        work: WorkDocumentSchema,
        timeline: ResolvedTimelineSchema,
      }),
      z.strictObject({
        status: z.literal('preview'),
        cardId: IdSchema,
        work: ProjectedWorkSchema,
        timeline: ResolvedTimelineSchema,
      }),
    ]),
    undoCount: z.int().nonnegative(),
    redoCount: z.int().nonnegative(),
    session: AcpSessionSchema,
    jobs: z.array(JobRecordSchema),
    uiTheme: z.enum(['dark', 'light']),
  })
  .transform(freezeTree);
/** 渲染进程收到的深只读快照。 */
export type WorkbenchSnapshot = z.infer<typeof WorkbenchSnapshotSchema>;
/** 与当前展示作品配对的绝对时间轴视图。 */
export type ResolvedTimeline = z.infer<typeof ResolvedTimelineSchema>;
/** 一项可观察的后台任务。 */
export type JobRecord = z.infer<typeof JobRecordSchema>;

/** 渲染进程通过固定结构化请求发起用户操作；卡审阅与直接编辑拥有不同的命令入口。 */
export const DesktopRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('command'), command: WorkCommandSchema }),
  z.strictObject({ type: z.literal('undo') }),
  z.strictObject({ type: z.literal('redo') }),
  z.strictObject({
    type: z.literal('review_card'),
    cardId: IdSchema,
    action: z.enum(['preview', 'end_preview', 'accept', 'reject']),
  }),
  z.strictObject({
    type: z.literal('tune_card'),
    cardId: IdSchema,
    paramId: IdSchema,
    value: z.union([z.string(), z.number(), z.boolean()]),
  }),
  z.strictObject({
    type: z.literal('send_prompt'),
    text: z.string(),
    selection: CanvasSelectionContextSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('permission_response'),
    requestId: IdSchema,
    optionId: IdSchema.nullable(),
  }),
  z.strictObject({
    type: z.literal('clarification_response'),
    requestId: IdSchema,
    answers: z.record(IdSchema, z.union([z.string(), z.array(z.string())])).nullable(),
  }),
  z.strictObject({ type: z.literal('set_session_config'), id: IdSchema, value: IdSchema }),
  z.strictObject({ type: z.literal('set_ui_theme'), uiTheme: UiThemeSchema }),
]);
/** 窄桥可发送的用户请求。 */
export type DesktopRequest = z.infer<typeof DesktopRequestSchema>;
/** 预加载层只暴露结构化请求与只读订阅；调用方卸载时须调用订阅返回的清理函数。 */
export interface DesktopBridgeApi {
  getSnapshot(): Promise<WorkbenchSnapshot>;
  dispatch(request: DesktopRequest): Promise<void>;
  subscribeSnapshot(listener: (snapshot: WorkbenchSnapshot) => void): () => void;
}
