import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// 未列出的厂商归海外组，须同时有对话模型及可单独使用的 API Key。地区变体按设置页约定分组。
const PROVIDER_POLICY = {
  domestic: [
    'deepseek',
    'moonshotai-cn',
    'kimi-coding',
    'zai-coding-cn',
    'qwen-token-plan-cn',
    'qwen-token-plan-individual-cn',
    'minimax-cn',
    'xiaomi',
    'xiaomi-token-plan-cn',
    'xiaomi-token-plan-ams',
    'xiaomi-token-plan-sgp',
  ],
  excluded: [
    'openai-codex',
    'google-ai-ultra',
    'github-copilot', // 订阅、专属 OAuth 客户端或账号令牌。
    'radius', // Pi 自有的上传和反馈网关。
    'amazon-bedrock',
    'azure',
    'google-vertex',
    'cloudflare-workers-ai',
    'cloudflare-ai-gateway', // 还需要云身份或其他端点字段。
  ],
  aliases: { 'moonshotai-cn': 'Kimi', 'zai-coding-cn': '智谱' },
  // Anthropic 的认证器优先查看订阅令牌，只向它提供普通 Key 变量。
  apiKeyOnly: { anthropic: 'ANTHROPIC_API_KEY' },
};

/** 从即将分发的生产依赖生成目录。认证器只看到变量名占位符，构建环境的凭据不会参与。 */
export async function generateBuiltinCatalog(bundleDir) {
  const scope = join(bundleDir, 'node_modules/@earendil-works');
  const { builtinProviders, getBuiltinModels, getBuiltinModelDataGeneratedAt } = await import(
    pathToFileURL(join(scope, 'pi-ai/dist/providers/all.js')).href
  );
  const piVersion = JSON.parse(
    readFileSync(join(scope, 'pi-coding-agent/package.json'), 'utf8'),
  ).version;
  const providers = [];
  for (const provider of builtinProviders()) {
    if (PROVIDER_POLICY.excluded.includes(provider.id) || !provider.auth?.apiKey) continue;
    const models = getBuiltinModels(provider.id).map(
      ({ id, name, input, contextWindow, reasoning }) => ({
        id,
        name,
        supportsImages: input.includes('image'),
        contextWindow,
        reasoning,
      }),
    );
    if (!models.length) continue;
    const only = PROVIDER_POLICY.apiKeyOnly[provider.id];
    const credential = await provider.auth.apiKey.resolve({
      ctx: { env: (name) => (!only || name === only ? name : undefined) },
      signal: new globalThis.AbortController().signal,
    });
    const keyEnv = credential?.source;
    if (
      !keyEnv ||
      credential.auth?.apiKey !== keyEnv ||
      !/^(?:[A-Z][A-Z0-9_]*_API_KEY|HF_TOKEN)$/u.test(keyEnv)
    )
      throw new Error('无法确定单 Key 环境变量：' + provider.id);
    const alias = PROVIDER_POLICY.aliases[provider.id];
    providers.push({
      id: provider.id,
      name: alias ? provider.name + '（' + alias + '）' : provider.name,
      group: PROVIDER_POLICY.domestic.includes(provider.id) ? 'domestic' : 'international',
      keyEnv,
      models,
    });
  }
  return {
    piVersion,
    generatedAt: new Date(getBuiltinModelDataGeneratedAt()).toISOString(),
    providers,
  };
}
