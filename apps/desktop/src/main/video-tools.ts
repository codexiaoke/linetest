import { VideoToolSchemas, type VideoToolName } from '@linetest/contracts';
import type { JobQueue } from './job-queue.js';
import type { WorkEditor } from './work-editor.js';
import { proposeTalkingHeadCutTool } from './video-tools/talking-head-tools.js';
import { proposeVlogMontageTool } from './video-tools/vlog-montage-tools.js';
import { proposeAudioPackage } from './video-tools/audio-package.js';
import {
  exportSubtitlesTool,
  exportVideoTool,
  preflightExportTool,
} from './video-tools/export-tools.js';
import {
  inspectFramesTool,
  inspectStoryboardTool,
  renderPreviewClipTool,
} from './video-tools/inspection-tools.js';
import {
  inspectAssetTool,
  inspectSourceFramesTool,
  searchAssetsTool,
} from './video-tools/analysis-tools.js';
import { importOrGenerateMediaTool } from './video-tools/media-assets.js';
import { synthesizeNarrationTool } from './video-tools/narration-tools.js';
import {
  getEditingGuideTool,
  getWorkOutlineTool,
  inspectClipTool,
  listAssetsTool,
  listDirectorPacksTool,
  queryProvenanceTool,
  readCustomSceneSourceTool,
} from './video-tools/outline-tools.js';
import {
  proposeCustomSceneTool,
  proposeRefreshSceneTemplatesTool,
} from './video-tools/scene-proposals.js';
import { proposeStoryboardDraftTool } from './video-tools/storyboard-draft.js';
import {
  proposeEffectTool,
  proposeNarrationTool,
  proposePortraitReflowTool,
  proposePrimitiveSceneTool,
  proposeSilentPacingTool,
  proposeTimelineEditTool,
  proposeTrimCaptureIdlesTool,
  withdrawChangeCardTool,
} from './video-tools/timeline-proposals.js';
import {
  createToolContext,
  type DirectorFrameInspector,
  type ToolContext,
  type VideoToolServices,
} from './video-tools/tool-context.js';

export { availableAudioTrack } from './audio-track-planning.js';
export type { VideoToolServices } from './video-tools/tool-context.js';

type ToolHandler = (ctx: ToolContext, input: unknown) => unknown;

/**
 * 全部视频语义工具的处理入口，按工具名一一登记；`satisfies` 保证新增工具时必须同步登记处理函数。
 * 实现按职责分布在 `video-tools/` 目录：只读感知、视觉自检、时间轴提案、画面提案、分镜初稿、素材、配音与导出。
 */
const TOOL_HANDLERS = {
  get_editing_guide: getEditingGuideTool,
  list_director_packs: listDirectorPacksTool,
  get_work_outline: getWorkOutlineTool,
  list_assets: listAssetsTool,
  inspect_asset: inspectAssetTool,
  inspect_source_frames: inspectSourceFramesTool,
  search_assets: searchAssetsTool,
  inspect_clip: inspectClipTool,
  query_provenance: queryProvenanceTool,
  read_custom_scene_source: readCustomSceneSourceTool,
  inspect_frames: inspectFramesTool,
  inspect_storyboard: inspectStoryboardTool,
  render_preview_clip: renderPreviewClipTool,
  propose_talking_head_cut: proposeTalkingHeadCutTool,
  propose_vlog_montage: proposeVlogMontageTool,
  propose_audio_package: (ctx, input) =>
    VideoToolSchemas.propose_audio_package.output.parse(
      proposeAudioPackage(ctx.editor, VideoToolSchemas.propose_audio_package.input.parse(input)),
    ),
  propose_portrait_reflow: proposePortraitReflowTool,
  propose_silent_pacing: proposeSilentPacingTool,
  propose_trim_capture_idles: proposeTrimCaptureIdlesTool,
  withdraw_change_card: withdrawChangeCardTool,
  propose_timeline_edit: proposeTimelineEditTool,
  propose_effect: proposeEffectTool,
  propose_primitive_scene: proposePrimitiveSceneTool,
  propose_scene_template: (ctx, input) =>
    proposeCustomSceneTool(ctx, input, 'propose_scene_template'),
  propose_custom_scene: (ctx, input) => proposeCustomSceneTool(ctx, input, 'propose_custom_scene'),
  propose_refresh_scene_templates: proposeRefreshSceneTemplatesTool,
  propose_storyboard_draft: proposeStoryboardDraftTool,
  import_media_asset: (ctx, input) => importOrGenerateMediaTool(ctx, input, 'import_media_asset'),
  generate_image_asset: (ctx, input) =>
    importOrGenerateMediaTool(ctx, input, 'generate_image_asset'),
  propose_narration: proposeNarrationTool,
  synthesize_narration: (ctx, input) => synthesizeNarrationTool(ctx, input, 'synthesize_narration'),
  batch_synthesize_narration: (ctx, input) =>
    synthesizeNarrationTool(ctx, input, 'batch_synthesize_narration'),
  preflight_export: preflightExportTool,
  export_subtitles: exportSubtitlesTool,
  export_video: exportVideoTool,
} satisfies Record<VideoToolName, ToolHandler>;

/** ACP 工具只通过本作品的读取、提案与受限导出入口，所有协议入参及出参在 socket 两端独立校验。 */
export async function videoTool(
  editor: WorkEditor,
  queue: JobQueue,
  inspector: DirectorFrameInspector,
  name: VideoToolName,
  input: unknown,
  request: AbortSignal,
  services: VideoToolServices = {},
) {
  request.throwIfAborted();
  const handler: ToolHandler | undefined = TOOL_HANDLERS[name];
  if (!handler) throw new Error('未知视频工具：' + String(name));
  return handler(createToolContext(editor, queue, inspector, request, services), input);
}
