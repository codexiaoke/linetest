import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { BuiltinProviderCatalogSchema, type BuiltinDirectorConfig } from '@linetest/contracts';

const provider = BuiltinProviderCatalogSchema.shape.providers.element;
const diskCatalog = BuiltinProviderCatalogSchema.extend({
  providers: z
    .array(
      provider
        .extend({
          // 目录中的字符串只能指向模型凭据，不能覆盖系统启动或 Node 配置。
          keyEnv: z.string().regex(/^(?:[A-Z][A-Z0-9_]*_API_KEY|HF_TOKEN)$/u),
        })
        .refine((p) => p.id !== 'anthropic' || p.keyEnv === 'ANTHROPIC_API_KEY'),
    )
    .min(1),
});

/** 宿主私有的目录额外保留启动厂商所需的单个 Key 变量名。 */
export type BuiltinCatalog = z.infer<typeof diskCatalog>;

/** 缺失或不完整的目录与缺失随包工具使用同一种就绪诊断。 */
export function readBuiltinCatalog(path: string) {
  try {
    return diskCatalog.parse(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    return undefined;
  }
}

/** 认证变量仅供宿主启动进程，设置页只接收版本、厂商和模型能力。 */
export function publicBuiltinCatalog(catalog: BuiltinCatalog) {
  return {
    ...catalog,
    providers: catalog.providers.map(({ id, name, group, models }) => ({
      id,
      name,
      group,
      models,
    })),
  };
}

/** 只有自定义端点允许用户声明能力；厂商与模型都须命中同一份随包目录。 */
export function builtinModel(config: BuiltinDirectorConfig, catalog: BuiltinCatalog | undefined) {
  if (config.provider === 'openai_compatible')
    return {
      provider: 'linetest-openai_compatible',
      keyEnv: 'LINETEST_BUILTIN_MODEL_KEY',
      supportsImages: config.supportsImages ?? false,
    };
  if (!catalog) throw new Error('内置导演的厂商目录缺失或损坏，请重新安装');
  const provider = catalog.providers.find((p) => p.id === config.provider);
  if (!provider)
    throw new Error('内置导演目录中没有所选厂商，请在「设置 → AI 导演」重新选择厂商和模型');
  const model = provider.models.find((m) => m.id === config.model);
  if (!model) throw new Error('所选模型不在此厂商的目录中，请在「设置 → AI 导演」重新选择模型');
  return { provider: provider.id, keyEnv: provider.keyEnv, supportsImages: model.supportsImages };
}
