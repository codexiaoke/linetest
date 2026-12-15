import type { VideoToolInput, VideoToolName } from '@linetest/contracts';
import { parseVideoToolInput } from '../../../acp-bridge/compact-tools.js';
import type { JobQueue } from '../../infra/job-queue.js';
import type { WorkEditor } from '../../domains/work/index.js';
import { applyStyleKitTool, inspectTemplateTool, searchTemplatesTool } from './templates/index.js';
import { proposeTalkingHeadCutTool } from './propose/talking-head-tools.js';
import { proposeVlogMontageTool } from './propose/vlog-montage-tools.js';
import { proposeAudioPackage } from './propose/audio-package.js';
import { exportCoverTool } from './deliver/cover-tool.js';
import { exportPublishTextTool } from './deliver/publish-tools.js';
import {
  exportSubtitlesTool,
  exportVideoTool,
  preflightExportTool,
} from './deliver/export-tools.js';
import {
  inspectFramesTool,
  inspectStoryboardTool,
  renderPreviewClipTool,
} from './read/inspection-tools.js';
import { inspectAssetTool, searchAssetsTool } from './read/analysis-tools.js';
import { importOrGenerateMediaTool } from './propose/media-assets.js';
import { alignNarrationTool, synthesizeNarrationTool } from './propose/narration-tools.js';
import { readSkillTool, getWorkOutlineTool, inspectClipTool } from './read/outline-tools.js';
import {
  proposeCustomSceneTool,
  proposeRefreshSceneTemplatesTool,
} from './propose/scene-proposals.js';
import { proposeStoryboardDraftTool } from './propose/storyboard-draft.js';
import {
  proposeNarrationTool,
  proposePortraitReflowTool,
  proposePrimitiveSceneTool,
  proposeSilentPacingTool,
  proposeTimelineEditTool,
  proposeTrimCaptureIdlesTool,
  withdrawChangeCardTool,
} from './propose/timeline-proposals.js';
import {
  createToolContext,
  type DirectorFrameInspector,
  type ToolContext,
  type VideoToolServices,
} from './tool-context.js';

export { availableAudioTrack } from '../../domains/speech/index.js';
export type { VideoToolServices } from './tool-context.js';

/** 视频工具统一调用入参对象，与 workbench 层约定签名严格对齐。 */
export interface VideoToolCall {
  editor: WorkEditor;
  queue: JobQueue;
  frames: DirectorFrameInspector;
  name: VideoToolName;
  input: unknown;
  request: AbortSignal;
  services?: VideoToolServices | undefined;
}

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
  search_templates: searchTemplatesTool,
  inspect_template: inspectTemplateTool,
  apply_style_kit: applyStyleKitTool,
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

function dispatchTool<Name extends VideoToolName>(name: Name, call: VideoToolCall): unknown {
  const { editor, queue, frames, input, request, services = {} } = call;
  const parsed = parseVideoToolInput(name, input);
  const ctx = createToolContext({
    editor,
    queue,
    inspector: frames,
    request,
    services,
    base: editor.proposalBase({
      plan: 'plan' in parsed ? parsed.plan : undefined,
      supersedesCardId: 'supersedesCardId' in parsed ? parsed.supersedesCardId : undefined,
    }),
  });
  return TOOL_HANDLERS[name](ctx, parsed);
}

/** ACP 工具只通过本作品的读取、提案与受限导出入口，所有协议入参及出参在 socket 两端独立校验。 */
export async function videoTool(call: VideoToolCall): Promise<unknown> {
  call.request.throwIfAborted();
  if (!Object.hasOwn(TOOL_HANDLERS, call.name)) throw new Error('未知工具：' + String(call.name));
  return dispatchTool(call.name, call);
}
