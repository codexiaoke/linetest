import { VideoToolSchemas } from '@linetest/contracts';
import { proposeVlogMontageCard } from '../vlog-montage-host.js';
import type { ToolContext } from './tool-context.js';

/** 导演只接收修改卡与无路径的预览摘要，素材与文件均由宿主管理。 */
export function proposeVlogMontageTool(ctx: ToolContext, input: unknown) {
  const schema = VideoToolSchemas.propose_vlog_montage;
  const { summary, supersedesCardId, ...options } = schema.input.parse(input);
  return schema.output.parse(
    proposeVlogMontageCard(ctx.editor, ctx.services.analysis, options, summary, supersedesCardId),
  );
}
