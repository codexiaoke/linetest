import {
  DirectorPackIdSchema,
  findBuiltinStyleKit,
  type VideoToolInput,
} from '@linetest/contracts';
import type { ToolContext } from '../tool-context.js';

/** 已装配目录时以其层级和来源为准，避免同名模板被内置项替换。 */
export function inspectTemplateTool(ctx: ToolContext, input: VideoToolInput<'inspect_template'>) {
  const { templates } = ctx.services;
  const template = templates
    ? templates.inspect(input)
    : input.kind === 'style_kit'
      ? findBuiltinStyleKit(input.id)
      : undefined;
  if (template) return template;
  const message = '找不到指定模板：' + input.id;
  if (DirectorPackIdSchema.safeParse(input.id).success)
    throw new Error(
      message + '。这是粗剪套件，请用 propose_auto_edit 的 storyboard_draft 分支传 packId。',
    );
  if (
    input.kind !== 'style_kit' &&
    (templates ? templates.resolveStyleKit(input.id) : findBuiltinStyleKit(input.id))
  )
    throw new Error(
      message + '。请用 kind=style_kit 查看风格包，整片换肤用 apply_style_kit 的 styleKitId。',
    );
  throw new Error(message + '。请从 search_templates 成对取 kind 和 id。');
}
