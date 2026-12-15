import { findBuiltinStyleKit, type VideoToolInput } from '@linetest/contracts';
import type { ToolContext } from '../tool-context.js';

/** 已装配目录时以其层级和来源为准，避免同名模板被内置项替换。 */
export function inspectTemplateTool(ctx: ToolContext, input: VideoToolInput<'inspect_template'>) {
  const { templates } = ctx.services;
  const template = templates
    ? templates.inspect(input)
    : input.kind === 'style_kit'
      ? findBuiltinStyleKit(input.id)
      : undefined;
  if (!template) throw new Error('找不到指定模板：' + input.id);
  return template;
}
