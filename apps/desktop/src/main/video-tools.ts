import type { VideoToolInput, VideoToolName } from '@linetest/contracts';
import { parseVideoToolInput } from '../acp-bridge/compact-tools.js';
import type { JobQueue } from './job-queue.js';
import type { WorkEditor } from './work-editor.js';
import { proposeTalkingHeadCutTool } from './video-tools/talking-head-tools.js';
import { proposeVlogMontageTool } from './video-tools/vlog-montage-tools.js';
import { proposeAudioPackage } from './video-tools/audio-package.js';
import { exportCoverTool } from './video-tools/cover-tool.js';
import { exportPublishTextTool } from './video-tools/publish-tools.js';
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
import { inspectAssetTool, searchAssetsTool } from './video-tools/analysis-tools.js';
import { importOrGenerateMediaTool } from './video-tools/media-assets.js';
import { alignNarrationTool, synthesizeNarrationTool } from './video-tools/narration-tools.js';
import { readSkillTool, getWorkOutlineTool, inspectClipTool } from './video-tools/outline-tools.js';
import {
  proposeCustomSceneTool,
  proposeRefreshSceneTemplatesTool,
} from './video-tools/scene-proposals.js';
import { proposeStoryboardDraftTool } from './video-tools/storyboard-draft.js';
import {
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

/** 分支参数在此通过完整协议校验，后续分派只接受已校验的判别值。 */
type ToolHandlers = {
  [Name in VideoToolName]: (ctx: ToolContext, input: VideoToolInput<Name>) => unknown;
};
const TOOL_HANDLERS: ToolHandlers = {
  request_from_user(ctx, input) {
    if (!ctx.services.requestFromUser) throw new Error('当前会话不支持用户请求卡');
    return ctx.services.requestFromUser(input);
  },
  read_skill: readSkillTool,
  get_work_outline: getWorkOutlineTool,
  inspect_asset: inspectAssetTool,
  search_assets: searchAssetsTool,
  inspect_clip: inspectClipTool,
  preview(ctx, input) {
    switch (input.mode) {
      case 'frames':
        return inspectFramesTool(ctx, input);
      case 'storyboard':
        return inspectStoryboardTool(ctx, input);
      case 'video':
        return renderPreviewClipTool(ctx, input);
    }
  },
  propose_auto_edit(ctx, input) {
    switch (input.kind) {
      case 'talking_head_cut':
        return proposeTalkingHeadCutTool(ctx, input);
      case 'vlog_montage':
        return proposeVlogMontageTool(ctx, input);
      case 'audio_package':
        return proposeAudioPackage(ctx, input);
      case 'portrait_reflow':
        return proposePortraitReflowTool(ctx, input);
      case 'silent_pacing':
        return proposeSilentPacingTool(ctx, input);
      case 'trim_capture_idles':
        return proposeTrimCaptureIdlesTool(ctx, input);
      case 'storyboard_draft':
        return proposeStoryboardDraftTool(ctx, input);
    }
  },
  withdraw_change_card: withdrawChangeCardTool,
  propose_timeline_edit: proposeTimelineEditTool,
  propose_scene(ctx, input) {
    switch (input.kind) {
      case 'primitive':
        return proposePrimitiveSceneTool(ctx, input);
      case 'template':
        return proposeCustomSceneTool(ctx, input);
      case 'refresh_templates':
        return proposeRefreshSceneTemplatesTool(ctx, input);
    }
  },
  propose_custom_scene: proposeCustomSceneTool,
  add_media: importOrGenerateMediaTool,
  propose_narration(ctx, input) {
    if (input.mode === 'align') return alignNarrationTool(ctx, input);
    return input.mode === 'synthesize'
      ? synthesizeNarrationTool(ctx, input)
      : proposeNarrationTool(ctx, input);
  },
  export(ctx, input) {
    switch (input.kind) {
      case 'preflight':
        return preflightExportTool(ctx, input);
      case 'subtitles':
        return exportSubtitlesTool(ctx, input);
      case 'video':
        return exportVideoTool(ctx, input);
      case 'cover':
        return exportCoverTool(ctx, input);
      case 'publish_text':
        return exportPublishTextTool(ctx, input);
    }
  },
};

/** ACP 工具只通过本作品的读取、提案与受限导出入口，所有协议入参及出参在 socket 两端独立校验。 */
export async function videoTool<Name extends VideoToolName>(
  editor: WorkEditor,
  queue: JobQueue,
  inspector: DirectorFrameInspector,
  name: Name,
  input: unknown,
  request: AbortSignal,
  services: VideoToolServices = {},
) {
  request.throwIfAborted();
  if (!Object.hasOwn(TOOL_HANDLERS, name)) throw new Error('未知工具：' + String(name));
  const parsed = parseVideoToolInput(name, input);
  return TOOL_HANDLERS[name](
    createToolContext(
      editor,
      queue,
      inspector,
      request,
      services,
      editor.proposalBase({
        plan: 'plan' in parsed ? parsed.plan : undefined,
        supersedesCardId: 'supersedesCardId' in parsed ? parsed.supersedesCardId : undefined,
      }),
    ),
    parsed,
  );
}
