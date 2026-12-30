import {
  VideoToolSchemas,
  type ModificationCard,
  type VideoToolInput,
  type VideoToolName,
} from '@linetest/contracts';
import { parseVideoToolInput } from '../../../acp-bridge/compact-tools.js';
import type { JobQueue } from '../../infra/job-queue.js';
import { cardChangedRangesSec, type WorkEditor } from '../../domains/work/index.js';
import { exportStatus } from './deliver/export-status.js';
import { exportCoverTool } from './deliver/cover-tool.js';
import { exportPublishTextTool } from './deliver/publish-tools.js';
import {
  exportSubtitlesTool,
  exportVideoTool,
  preflightExportTool,
} from './deliver/export-tools.js';
import { previewCanvas } from './read/inspection-tools.js';
import { inspectMediaTool } from './read/analysis-tools.js';
import { speakNarrationTool } from './propose/narration-tools.js';
import { inspectWorkTool } from './read/inspect-work.js';
import { proposeCustomSceneTool } from './propose/scene-proposals.js';
import { guardSceneWrite } from './production-gate.js';
import { editTimelineTool } from './propose/timeline-proposals.js';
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
  ask_user(ctx, input) {
    if (!ctx.services.requestFromUser) throw new Error('当前会话不支持用户请求卡');
    return ctx.services.requestFromUser(input);
  },
  inspect_work: inspectWorkTool,
  inspect_media: inspectMediaTool,
  write_scene(ctx, input) {
    return proposeCustomSceneTool(guardSceneWrite(ctx, input.clipId), input);
  },
  speak_narration: speakNarrationTool,
  edit_timeline: editTimelineTool,
  preview_canvas: previewCanvas,
  export_work(ctx, input) {
    switch (input.kind) {
      case 'status':
        return exportStatus(ctx, input);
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
  orchestrator_capabilities(ctx, input) {
    if (!ctx.services.orchestrator) throw new Error('当前会话不支持委派子智能体');
    return ctx.services.orchestrator.capabilities(input);
  },
  delegate_task(ctx, input) {
    if (!ctx.services.orchestrator) throw new Error('当前会话不支持委派子智能体');
    return ctx.services.orchestrator.delegateTask(input, ctx.request);
  },
  task_status(ctx, input) {
    if (!ctx.services.orchestrator) throw new Error('当前会话不支持委派子智能体');
    return ctx.services.orchestrator.taskStatus(input);
  },
  task_cancel(ctx, input) {
    if (!ctx.services.orchestrator) throw new Error('当前会话不支持委派子智能体');
    return ctx.services.orchestrator.taskCancel(input);
  },
};

async function dispatchTool<Name extends VideoToolName>(
  name: Name,
  call: VideoToolCall,
): Promise<unknown> {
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
  const result = await TOOL_HANDLERS[name](ctx, parsed);
  if (result && typeof result === 'object' && 'card' in result) {
    const card = (result as { card: ModificationCard }).card;
    const changedRangesSec = cardChangedRangesSec(editor, ctx.base, card);
    if (changedRangesSec?.length) return { ...result, changedRangesSec };
  }
  return result;
}

/** ACP 工具只通过本作品的读取、提案与受限导出入口，所有协议入参及出参在 socket 两端独立校验。 */
export async function videoTool(call: VideoToolCall): Promise<unknown> {
  call.request.throwIfAborted();
  if (!Object.hasOwn(TOOL_HANDLERS, call.name)) throw new Error('未知工具：' + String(call.name));
  return VideoToolSchemas[call.name].output.parse(await dispatchTool(call.name, call));
}
