import { z } from 'zod';
import { IdSchema } from '../shared/fields.js';

/** 仅接受无凭据、查询串和片段的接口根地址；本地服务可使用明文 HTTP。 */
const modelEndpoint = z
  .string()
  .trim()
  .refine((value) => {
    const url = URL.parse(value);
    return (
      url &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      !/[\s\\$]/u.test(value) &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    );
  }, '请输入有效的 HTTPS 接口地址，本机服务可使用 HTTP');

/** 保存与连接测试使用同一配置约束；自定义地址必填，目录成员由宿主核验。 */
const builtinDirectorFields = z.strictObject({
  provider: z.string().trim().min(1).max(128),
  supportsImages: z.boolean().optional(),
  model: z.string().trim().min(1).max(256),
  baseUrl: modelEndpoint.optional(),
  apiKey: z
    .string()
    .trim()
    .min(1)
    .max(8192)
    .regex(/^[^\s\p{Cc}]+$/u)
    .optional(),
});
/** 自定义厂商须提供根地址；原生厂商的接口与图片能力来自目录。 */
export const BuiltinDirectorConfigSchema = builtinDirectorFields.refine(
  (value) =>
    value.provider === 'openai_compatible'
      ? Boolean(value.baseUrl)
      : value.baseUrl === undefined && value.supportsImages === undefined,
  { message: '请检查所选厂商的接口地址', path: ['baseUrl'] },
);
/** 主进程持有的内置导演模型配置，严禁向渲染进程回传此对象。 */
export type BuiltinDirectorConfig = z.infer<typeof BuiltinDirectorConfigSchema>;
/** 快照只展示公开的连接参数和 Key 配置状态。 */
export const BuiltinDirectorSummarySchema = builtinDirectorFields.omit({ apiKey: true }).extend({
  apiKeyConfigured: z.boolean(),
  supportsImages: z.boolean(),
});

/** 兼容网关采用的请求协议，独立于厂商账号标识。 */
export const BuiltinApiFormatSchema = z.enum([
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai',
]);
/** 账号发起模型请求时使用的协议。 */
export type BuiltinApiFormat = z.infer<typeof BuiltinApiFormatSchema>;

/** 目录外模型须明确声明图片、推理能力与上下文窗口（token 数）。 */
export const BuiltinCustomModelSchema = z.strictObject({
  id: IdSchema,
  name: IdSchema.optional(),
  supportsImages: z.boolean(),
  reasoning: z.boolean(),
  contextWindow: z.int().positive(),
});
/** 经校验的自定义模型能力。 */
export type BuiltinCustomModel = z.infer<typeof BuiltinCustomModelSchema>;

const providerFields = builtinDirectorFields
  .pick({ provider: true, baseUrl: true, apiKey: true })
  .extend({
    id: IdSchema,
    name: z.string().trim().min(1).max(80),
    enabled: z.boolean().default(true),
    apiFormat: BuiltinApiFormatSchema.optional(),
    compat: z.strictObject({ reasoningContentField: z.boolean().optional() }).optional(),
    enabledModelIds: z.array(IdSchema).default([]),
    customModels: z.array(BuiltinCustomModelSchema).default([]),
  });

/** 自定义网关没有内置根地址，不能将它的密钥误发到默认厂商。 */
function hasEndpoint(account: { provider: string; baseUrl?: string | undefined }) {
  return !!account.baseUrl || !/^(?:custom|.+[_-]compatible)$/u.test(account.provider);
}
const missingEndpoint = { message: '自定义接口须提供根地址', path: ['baseUrl'] };

/** 主进程私有账号，沿用单厂商配置的密钥和接口地址约束。 */
export const BuiltinProviderAccountSchema = providerFields.refine(hasEndpoint, missingEndpoint);
/** 仅可保存在本机配置文件的厂商账号。 */
export type BuiltinProviderAccount = z.infer<typeof BuiltinProviderAccountSchema>;

/** 公开摘要拒绝携带 apiKey 的对象，避免把私有账号直接用于工作台快照。 */
export const BuiltinProviderSummarySchema = providerFields
  .omit({ apiKey: true })
  .extend({ apiKeyConfigured: z.boolean() })
  .refine(hasEndpoint, missingEndpoint);
/** 工作台可展示的无凭据账号信息。 */
export type BuiltinProviderSummary = z.infer<typeof BuiltinProviderSummarySchema>;

/** 账号 ID 与模型 ID 一起寻址，同一厂商可以登记多个账号。 */
export const BuiltinModelRefSchema = z.strictObject({ providerId: IdSchema, modelId: IdSchema });
/** 引用已登记账号下的模型。 */
export type BuiltinModelRef = z.infer<typeof BuiltinModelRefSchema>;

/** 视觉路由可自动选择或显式关闭。备用模型只保存同一账号下的模型 ID。 */
export const BuiltinDirectorRoutingSchema = z.strictObject({
  defaultModel: BuiltinModelRefSchema.extend({
    thinkingLevel: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
  }).optional(),
  visionModel: z.union([z.literal('auto'), BuiltinModelRefSchema, z.null()]).default('auto'),
  sameProviderFallbackModelId: IdSchema.nullable().optional(),
});
/** 已填入视觉路由默认值的模型选择。 */
export type BuiltinDirectorRouting = z.infer<typeof BuiltinDirectorRoutingSchema>;

/** 工作台与本机配置共用联网查资料开关，旧配置默认开启。 */
export const WebResearchConfigSchema = z.strictObject({ enabled: z.boolean().default(true) });
/** 已填入默认值的联网偏好。 */
export type WebResearchConfig = z.infer<typeof WebResearchConfigSchema>;
