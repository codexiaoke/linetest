import type { z } from 'zod';
import { inspectMediaTool } from './inspection.js';
import { exportWorkTool } from './media-export.js';
import { speakNarrationTool } from './narration.js';
import {
  delegateTaskTool,
  orchestratorCapabilitiesTool,
  taskCancelTool,
  taskStatusTool,
} from './orchestration.js';
import { inspectWorkTool, askUserTool } from './outline.js';
import { previewCanvasTool } from './preview.js';
import { writeSceneTool } from './scene.js';
import { editTimelineTool } from './timeline.js';

export { MAX_BGM_CLIPS, MAX_BGM_BEATS } from './outline.js';
export { BuiltinDirectorToolSchemas, type BuiltinDirectorToolName } from './builtin.js';
export {
  DelegatedTaskReceiptSchema,
  OrchestratorAgentTargetSchema,
  SUBAGENT_READ_ONLY_VIDEO_TOOLS,
  SubagentRoleSchema,
  type DelegatedTaskReceipt,
  type OrchestratorAgentTarget,
  type SubagentReadOnlyVideoToolName,
  type SubagentRole,
} from './orchestration.js';
export { TemplateToolSchemas } from './templates.js';
export { IMAGE_INPUT_NOTICE, type MotionInspection, type MotionTrace } from './preview.js';
export {
  ExportPreflightIssueSchema,
  ExportPreflightSchema,
  InlineTransitionSpecSchema,
  LayoutIssueSchema,
  MediaPluginPublicSummarySchema,
  SceneTemplateIdSchema,
  SfxPresetIdSchema,
  type ExportPreflight,
  type ExportPreflightIssue,
  type MediaPluginPublicSummary,
  type SceneTemplateId,
  type SfxPresetId,
} from './shared.js';
export {
  TimelineOpSchema,
  SmartZoomInputSchema,
  ColorGradeInputSchema,
  PrivacyBlurInputSchema,
} from './timeline.js';

/** 内置导演和外部 ACP 共享此清单。模板查询并入作品检查，不再单独注册。 */
export const VideoToolSchemas = {
  inspect_work: inspectWorkTool,
  inspect_media: inspectMediaTool,
  write_scene: writeSceneTool,
  edit_timeline: editTimelineTool,
  speak_narration: speakNarrationTool,
  preview_canvas: previewCanvasTool,
  ask_user: askUserTool,
  export_work: exportWorkTool,
  orchestrator_capabilities: orchestratorCapabilitiesTool,
  delegate_task: delegateTaskTool,
  task_status: taskStatusTool,
  task_cancel: taskCancelTool,
} as const;

/** 工具名称仅限随当前作品会话注入的清单。 */
export type VideoToolName = keyof typeof VideoToolSchemas;
/** 按工具名称取得校验后的入参。 */
export type VideoToolInput<Name extends VideoToolName> = z.infer<
  (typeof VideoToolSchemas)[Name]['input']
>;
/** 按工具名称取得校验后的出参。 */
export type VideoToolOutput<Name extends VideoToolName> = z.infer<
  (typeof VideoToolSchemas)[Name]['output']
>;
