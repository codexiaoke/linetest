import { BuiltinProviderAccountSchema, type AppConfig } from '@linetest/contracts';

const PROVIDER_NAMES = new Map([
  ['deepseek', 'DeepSeek'],
  ['openai', 'OpenAI'],
  ['anthropic', 'Anthropic'],
  ['google', 'Google Gemini'],
  ['openai_compatible', '自定义兼容接口'],
]);

type MigrationResult =
  | { readonly status: 'noop' | 'migrated'; readonly config: AppConfig }
  | { readonly status: 'failed'; readonly config: AppConfig; readonly warning: string };

/** 工作台切换读口前仍依赖旧字段。仅为空池补一次账号，绝不覆盖用户已配置的路由。 */
export function migrateLegacyBuiltinDirectorConfig(config: AppConfig): MigrationResult {
  const legacy = config.builtinDirector;
  if (!legacy || config.builtinProviders.length > 0) return { status: 'noop', config };

  const { provider, model, apiKey } = legacy;
  const safeProvider = provider.replace(/[^a-zA-Z0-9_-]+/gu, '-');
  const account = BuiltinProviderAccountSchema.safeParse({
    id: `migrated-builtin-${safeProvider}`,
    name: PROVIDER_NAMES.get(provider) ?? provider,
    provider,
    enabled: true,
    enabledModelIds: [model],
    ...(apiKey !== undefined && { apiKey }),
    ...(provider === 'openai_compatible' && {
      apiFormat: 'openai-completions',
      baseUrl: legacy.baseUrl,
      customModels: [
        {
          id: model,
          supportsImages: legacy.supportsImages ?? false,
          reasoning: false,
          contextWindow: 128_000,
        },
      ],
    }),
  });
  if (!account.success) {
    // 校验详情可能包含用户输入，提示不得拼接原值或异常。
    return {
      status: 'failed',
      config,
      warning: '旧版内置导演账号未能自动迁移，原配置已保留。请检查厂商和模型设置。',
    };
  }

  return {
    status: 'migrated',
    config: {
      ...config,
      builtinProviders: [account.data],
      builtinRouting: {
        visionModel: 'auto',
        ...config.builtinRouting,
        defaultModel: config.builtinRouting?.defaultModel ?? {
          providerId: account.data.id,
          modelId: model,
        },
      },
    },
  };
}
