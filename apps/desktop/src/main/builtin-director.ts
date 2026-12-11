import { mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  BUILTIN_DIRECTOR,
  BUILTIN_MODEL_PROVIDERS,
  type BuiltinDirectorConfig,
  type AgentChannelAvailability,
} from '@linetest/contracts';
import { defaultBundledAdaptersDir } from './agent-adapters.js';
import { writeFileAtomic } from './atomic-fs.js';
import { redactBuiltinText } from './builtin-director-redaction.js';

const KEY_ENV = 'LINETEST_BUILTIN_MODEL_KEY';

/** 仅从宿主随包位置定位适配器与 Pi，绝不在 PATH 上寻找同名程序。 */
export function builtinFiles(adaptersDir: string | null | undefined = defaultBundledAdaptersDir()) {
  if (!adaptersDir) return;
  const adapter = join(adaptersDir, 'pi-acp.mjs');
  const cli = join(
    dirname(adaptersDir),
    'builtin-agent/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js',
  );
  const redaction = join(dirname(adaptersDir), 'builtin-agent/protect-history.ts');
  if (
    statSync(redaction, { throwIfNoEntry: false })?.isFile() &&
    statSync(adapter, { throwIfNoEntry: false })?.isFile() &&
    statSync(cli, { throwIfNoEntry: false })?.isFile()
  )
    return {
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

function baseUrl(config: BuiltinDirectorConfig) {
  return (config.baseUrl ?? BUILTIN_MODEL_PROVIDERS[config.provider].baseUrl).replace(/\/+$/, '');
}

/** 密钥与完整接口地址绑定，换厂商或路径时必须重新输入。 */
export function bindBuiltinConfig(
  next: BuiltinDirectorConfig,
  saved?: BuiltinDirectorConfig,
): BuiltinDirectorConfig {
  const address = baseUrl(next);
  const same = saved && saved.provider === next.provider && baseUrl(saved) === address;
  if (saved?.apiKey && !next.apiKey && !same)
    throw new Error('更换厂商或接口地址后，请重新输入模型 Key');
  const apiKey = next.apiKey ?? (same ? saved.apiKey : undefined);
  if (apiKey && (next.model.includes(apiKey) || address.includes(apiKey)))
    throw new Error('请从模型或接口地址中移除 Key');
  return { ...next, baseUrl: address, ...(apiKey ? { apiKey } : {}) };
}

/** 向渲染进程只投影四个公开字段。 */
export function summarizeBuiltinConfig(config: BuiltinDirectorConfig) {
  return {
    provider: config.provider,
    model: config.model,
    baseUrl: baseUrl(config),
    apiKeyConfigured: Boolean(config.apiKey),
  };
}

/** 最小连接测试不传作品内容。拒绝重定向，防止凭据随请求转往未确认端点。 */
export async function testBuiltinConnection(config: BuiltinDirectorConfig) {
  if (!config.apiKey) throw new Error('未配置模型 Key');
  const response = await fetch(baseUrl(config) + '/models', {
    headers: { Authorization: 'Bearer ' + config.apiKey },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  }).catch(() => {
    throw new Error('无法连接模型接口，请检查地址和网络');
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const detail = body && typeof body === 'object' && 'error' in body ? body.error : undefined;
    const message =
      detail &&
      typeof detail === 'object' &&
      'message' in detail &&
      typeof detail.message === 'string'
        ? detail.message
        : response.statusText;
    throw new Error(
      '模型服务返回 HTTP ' +
        response.status +
        ' ' +
        redactBuiltinText(message, config.apiKey).slice(0, 300),
    );
  }
  if (!body || typeof body !== 'object' || !('data' in body) || !Array.isArray(body.data))
    throw new Error('接口未返回 OpenAI 兼容模型列表，请检查地址');
}

/** 每次启动前原子生成无凭据的模型配置；适配器也有自己的 HOME，避免读取全局命令、扩展和会话索引。 */
export function prepareBuiltinProfile(
  directory: string,
  config: BuiltinDirectorConfig,
): NodeJS.ProcessEnv {
  if (!config.apiKey) throw new Error('未配置模型 Key，请前往「设置 → AI 导演」');
  const home = join(directory, 'home');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const provider = 'linetest-' + config.provider;
  writeFileAtomic(
    join(directory, 'models.json'),
    JSON.stringify({
      providers: {
        [provider]: {
          api: 'openai-completions',
          baseUrl: baseUrl(config),
          apiKey: '$' + KEY_ENV,
          authHeader: true,
          models: [{ id: config.model, input: ['text', 'image'] }],
        },
      },
    }),
  );
  writeFileAtomic(
    join(directory, 'settings.json'),
    JSON.stringify({
      defaultProvider: provider,
      defaultModel: config.model,
      enabledModels: [provider + '/' + config.model],
      enableAnalytics: false,
      quietStartup: true,
      enableSkillCommands: false,
    }),
  );
  return {
    HOME: home,
    USERPROFILE: home,
    PI_CODING_AGENT_DIR: directory,
    PI_CODING_AGENT_SESSION_DIR: join(directory, 'sessions'),
    PI_OFFLINE: '1',
    PI_TELEMETRY: '0',
    PI_SKIP_VERSION_CHECK: '1',
    [KEY_ENV]: config.apiKey,
  };
}
