import { mkdirSync, statSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  BUILTIN_DIRECTOR,
  type BuiltinDirectorConfig,
  type AgentChannelAvailability,
  type SessionConfigItem,
} from '@linetest/contracts';
import { defaultBundledAdaptersDir } from '../acp/agent-adapters.js';
import { writeFileAtomic } from '../../infra/atomic-fs.js';
import {
  builtinModel,
  readBuiltinCatalog,
  type BuiltinCatalog,
} from './builtin-provider-catalog.js';

/** 仅从宿主随包位置定位适配器与 Pi，绝不在 PATH 上寻找同名程序。 */
export function builtinFiles(adaptersDir: string | null | undefined = defaultBundledAdaptersDir()) {
  if (!adaptersDir) return;
  const adapter = join(adaptersDir, 'pi-acp.mjs');
  const cli = join(
    dirname(adaptersDir),
    'builtin-agent/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js',
  );
  const redaction = join(dirname(adaptersDir), 'builtin-agent/protect-history.ts');
  const probe = join(dirname(redaction), 'connection-probe.mjs');
  const catalog = readBuiltinCatalog(join(dirname(redaction), 'provider-catalog.json'));
  if (
    catalog &&
    statSync(probe, { throwIfNoEntry: false })?.isFile() &&
    statSync(redaction, { throwIfNoEntry: false })?.isFile() &&
    statSync(adapter, { throwIfNoEntry: false })?.isFile() &&
    statSync(cli, { throwIfNoEntry: false })?.isFile()
  )
    return {
      catalog,
      probe,
      adapter,
      cli,
      redaction,
      notices: join(dirname(redaction), 'THIRD_PARTY_NOTICES.txt'),
    };
}

/** 内置导演无需安装本机 CLI；模型 Key 与随包资源分别诊断。 */
export function builtinAvailability(
  config: BuiltinDirectorConfig | undefined,
  filesPresent: boolean,
): AgentChannelAvailability {
  const status = !filesPresent ? 'missing_bundle' : config?.apiKey ? 'ready' : 'missing_key';
  return {
    id: 'builtin',
    agent: BUILTIN_DIRECTOR,
    cliCommand: 'pi',
    cliInstalled: false,
    status,
    adapterSource: 'bundled',
    canPrepareAdapter: false,
    preparing: false,
  };
}

/** Pi 会按凭据内容切换认证协议，避免将误贴的订阅令牌作为 API Key 保存或发送。 */
function checkBuiltinKey(keyEnv: string, key: string) {
  if (keyEnv === 'OPENAI_API_KEY' && !key.startsWith('sk-'))
    throw new Error('请输入以 sk- 开头的 OpenAI API Key，此处仅支持 API Key');
  if (keyEnv === 'ANTHROPIC_API_KEY' && key.includes('sk-ant-oat'))
    throw new Error('请输入 Anthropic API Key，此处不支持订阅令牌');
}

function normalizeBaseUrl(baseUrl: string | undefined): string | undefined {
  return baseUrl?.replace(/\/+$/, '');
}

function resolveBoundApiKey(
  next: BuiltinDirectorConfig,
  saved: BuiltinDirectorConfig | undefined,
  address: string | undefined,
): string | undefined {
  const same =
    saved && saved.provider === next.provider && normalizeBaseUrl(saved.baseUrl) === address;
  if (saved?.apiKey && !next.apiKey && !same) {
    throw new Error('更换厂商或接口地址后，请重新输入模型 Key');
  }
  return next.apiKey ?? (same ? saved.apiKey : undefined);
}

/** 密钥与完整接口地址绑定，换厂商或路径时必须重新输入。 */
export function bindBuiltinConfig(
  next: BuiltinDirectorConfig,
  saved: BuiltinDirectorConfig | undefined,
  catalog: BuiltinCatalog | undefined,
): BuiltinDirectorConfig {
  const address = normalizeBaseUrl(next.baseUrl);
  const apiKey = resolveBoundApiKey(next, saved, address);
  const { keyEnv } = builtinModel(next, catalog);
  if (apiKey) {
    checkBuiltinKey(keyEnv, apiKey);
    if (next.model.includes(apiKey) || address?.includes(apiKey)) {
      throw new Error('请从模型或接口地址中移除 Key');
    }
  }
  return { ...next, ...(address && { baseUrl: address }), ...(apiKey ? { apiKey } : {}) };
}

/** 向渲染进程只投影公开配置和模型能力。 */
export function summarizeBuiltinConfig(
  config: BuiltinDirectorConfig,
  catalog: BuiltinCatalog | undefined,
) {
  return {
    provider: config.provider,
    model: config.model,
    ...(config.baseUrl && { baseUrl: config.baseUrl }),
    supportsImages: builtinModel(config, catalog).supportsImages,
    apiKeyConfigured: Boolean(config.apiKey),
  };
}

/** 生成当前已配置厂商在会话侧栏可切换的模型目录（仅限同一 Key 所属厂商，不跨厂商暴露）。 */
export function builtinSessionModelConfig(
  config: BuiltinDirectorConfig,
  catalog: BuiltinCatalog | undefined,
): SessionConfigItem {
  const { provider } = builtinModel(config, catalog);
  const catalogProvider =
    config.provider === 'openai_compatible'
      ? undefined
      : catalog?.providers.find((p) => p.id === config.provider);
  const models = catalogProvider
    ? catalogProvider.models.map((m) => ({
        id: provider + '/' + m.id,
        label: m.name === m.id ? m.id : m.name,
      }))
    : [{ id: provider + '/' + config.model, label: config.model }];
  return {
    kind: 'session_config',
    id: 'model',
    label: '模型',
    value: provider + '/' + config.model,
    options: models,
  };
}

/** 每次启动前原子生成无凭据的模型配置；适配器也有自己的 HOME，避免读取全局命令、扩展和会话索引。 */
export function prepareBuiltinProfile(
  directory: string,
  config: BuiltinDirectorConfig,
  catalog: BuiltinCatalog | undefined,
  systemPrompt: string,
): NodeJS.ProcessEnv {
  if (!config.apiKey) throw new Error('未配置模型 Key，请前往「设置 → AI 导演」');
  const home = join(directory, 'home');
  const { provider, keyEnv, supportsImages } = builtinModel(config, catalog);
  const modelConfig = builtinSessionModelConfig(config, catalog);
  const env = builtinEnvironment(home, directory, keyEnv, config.apiKey);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileAtomic(join(directory, 'SYSTEM.md'), systemPrompt);
  const modelsFile = join(directory, 'models.json');
  if (config.provider === 'openai_compatible')
    writeFileAtomic(
      modelsFile,
      JSON.stringify({
        providers: {
          [provider]: {
            api: 'openai-completions',
            baseUrl: config.baseUrl,
            apiKey: '$' + keyEnv,
            authHeader: true,
            models: [{ id: config.model, input: supportsImages ? ['text', 'image'] : ['text'] }],
          },
        },
      }),
    );
  else rmSync(modelsFile, { force: true }); // 从自定义切回目录厂商时一并清除旧覆盖。
  writeFileAtomic(
    join(directory, 'settings.json'),
    JSON.stringify({
      defaultProvider: provider,
      defaultModel: config.model,
      enabledModels: modelConfig.options.map((option) => option.id),
      enableAnalytics: false,
      quietStartup: true,
      enableSkillCommands: false,
    }),
  );
  return env;
}

/** 私有 HOME、离线标志和唯一的凭据入口供 ACP 会话与连接探测共同使用。 */
export function builtinEnvironment(
  home: string,
  directory: string,
  keyEnv: string,
  key: string,
): NodeJS.ProcessEnv {
  checkBuiltinKey(keyEnv, key);
  return {
    HOME: home,
    USERPROFILE: home,
    PI_CODING_AGENT_DIR: directory,
    // Pi 的离线模式禁止联网刷新模型目录和版本检查。
    PI_OFFLINE: '1',
    PI_SKIP_VERSION_CHECK: '1',
    LINETEST_BUILTIN_KEY_ENV: keyEnv,
    [keyEnv]: key,
  };
}
