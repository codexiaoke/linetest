import { z } from 'zod';
import { PlanEntryItemSchema } from '../acp.js';
import { SafeHttpsUrlSchema } from '../config.js';

/** 仅由内置导演注册，外部 ACP 的核心工具清单和上下文预算保持不变。 */
export const BuiltinDirectorToolSchemas = {
  update_plan: {
    description: '用完整步骤列表更新本轮计划和进度。',
    input: z.strictObject({ entries: z.array(PlanEntryItemSchema) }),
    output: z.strictObject({ updated: z.literal(true), count: z.int().nonnegative() }),
  },
  web_search: {
    description: '按关键词搜索公开网页，返回标题、链接和摘要。',
    input: z.strictObject({
      query: z.string().trim().min(1).max(128),
      count: z.int().min(1).max(20).optional(),
    }),
    output: z.strictObject({
      provider: z.string(),
      results: z.array(
        z.strictObject({
          title: z.string(),
          url: z.string(),
          snippet: z.string(),
          publishedAt: z.string().optional(),
        }),
      ),
    }),
  },
  web_fetch: {
    description: '读取 HTTPS 网页正文，返回 Markdown 和截断标记。',
    input: z.strictObject({
      url: SafeHttpsUrlSchema,
      maxChars: z.int().min(500).max(40000).optional(),
    }),
    output: z.strictObject({
      url: SafeHttpsUrlSchema,
      sourceUrl: SafeHttpsUrlSchema,
      title: z.string(),
      markdown: z.string(),
      truncated: z.boolean(),
    }),
  },
} as const;

/** 内置导演可原生调用的工具名。 */
export type BuiltinDirectorToolName = keyof typeof BuiltinDirectorToolSchemas;
