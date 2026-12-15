import { AutoEditBranches } from '@linetest/contracts';
import { proposeVlogMontageCard } from '../../session/vlog-montage-host.js';
import type { ToolContext } from '../tool-context.js';

/** 导演只接收修改卡与无路径的预览摘要，素材与文件均由宿主管理；入参已由 propose_auto_edit 联合契约校验。 */
export async function proposeVlogMontageTool(
  ctx: ToolContext,
  input: ReturnType<typeof AutoEditBranches.vlog_montage.input.parse>,
) {
  const { summary, supersedesCardId, ...rest } = input;
  // 判别字段 kind 只用于工具分派，不进入剪辑规划参数。
  const options = { ...rest };
  delete (options as { kind?: unknown }).kind;
  delete options.plan;
  return AutoEditBranches.vlog_montage.output.parse(
    await proposeVlogMontageCard({
      editor: ctx.editor,
      analysis: ctx.services.analysis,
      rawOptions: options,
      summary,
      supersedesCardId,
      signal: ctx.request,
      prefix: ctx.base,
    }),
  );
}
