import { BUILTIN_STYLE_KITS, type TemplateToolSchemas } from '@linetest/contracts';
import type { ToolContext } from '../tool-context.js';

type SearchInput = ReturnType<typeof TemplateToolSchemas.search_templates.input.parse>;
type SearchResult = ReturnType<typeof TemplateToolSchemas.search_templates.output.parse>;

/** 风格包不限制画幅。未装配目录时只列可直接应用的内置风格，不暴露仅有元数据的画件。 */
function searchBuiltinStyles({ kind, source, genre, query }: SearchInput): SearchResult {
  if ((kind && kind !== 'style_kit') || (source && source !== 'builtin')) {
    return { items: [], total: 0 };
  }
  const tokens = (query ?? '')
    .trim()
    .toLowerCase()
    .split(/[\s,，、/]+/u)
    .filter(Boolean);
  const items = BUILTIN_STYLE_KITS.filter((kit) => {
    if (genre && !kit.genres.includes(genre)) return false;
    const fields = [kit.id, kit.name, kit.tagline, kit.description, ...kit.tags, ...kit.genres].map(
      (field) => field.toLowerCase(),
    );
    return tokens.every((token) => fields.some((field) => field.includes(token)));
  }).map(({ id, name, tagline, source, genres, tags }) => ({
    kind: 'style_kit' as const,
    id,
    name,
    tagline,
    source,
    genres,
    tags,
    userPriority: false,
  }));
  return { items, total: items.length };
}

/** 同一优先级内保留目录的相关性顺序，截断摘要时保留匹配总数。 */
export function searchTemplatesTool(ctx: ToolContext, input: SearchInput): SearchResult {
  const { items, total } = ctx.services.templates?.search(input) ?? searchBuiltinStyles(input);
  return {
    items: items
      .map((item) => ({ ...item, userPriority: item.source === 'user' }))
      .sort((a, b) => Number(b.userPriority) - Number(a.userPriority))
      .slice(0, input.limit),
    total,
  };
}
