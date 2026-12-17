import {
  DirectorPackIdSchema,
  findBuiltinStyleKit,
  type VideoToolInput,
  type VideoToolOutput,
} from '@linetest/contracts';
import type { ToolContext } from '../tool-context.js';

function stripThumbnail(
  template: VideoToolOutput<'inspect_template'>,
): VideoToolOutput<'inspect_template'> {
  if (!('thumbnailDataUrl' in template) || template.thumbnailDataUrl === undefined) return template;
  const copy = { ...template };
  delete copy.thumbnailDataUrl;
  return copy;
}

/** 已装配目录时以其层级和来源为准，避免同名模板被内置项替换；对外输出剥离 Base64 缩略图。 */
export function inspectTemplateTool(ctx: ToolContext, input: VideoToolInput<'inspect_template'>) {
  const { templates } = ctx.services;
  const template = templates
    ? templates.inspect(input)
    : !input.kind || input.kind === 'style_kit'
      ? findBuiltinStyleKit(input.id)
      : undefined;
  if (template) return stripThumbnail(template);
  const message = '找不到指定模板：' + input.id;
  if (DirectorPackIdSchema.safeParse(input.id).success)
    throw new Error(
      message +
        '。旧版粗剪 packId 已并入统一风格包，请用 search_templates(kind="style_kit") 检索，并传 styleKitId 给 apply_style_kit 或 storyboard_draft。',
    );
  if (
    input.kind &&
    input.kind !== 'style_kit' &&
    (templates ? templates.resolveStyleKit(input.id) : findBuiltinStyleKit(input.id))
  )
    throw new Error(
      message +
        '。请用 kind=style_kit（或省略 kind）查看风格包，整片换肤用 apply_style_kit 的 styleKitId。',
    );
  if (input.kind && templates) {
    const actual = templates.inspect({ id: input.id });
    if (actual) {
      const actualKind =
        'visualTheme' in actual ? 'style_kit' : 'beats' in actual ? 'blueprint' : 'component';
      throw new Error(
        `${message}。该 ID 属于 kind="${actualKind}"，请传 kind="${actualKind}" 或省略 kind。`,
      );
    }
  }
  throw new Error(message + '。请从 search_templates 取有效 id。');
}
