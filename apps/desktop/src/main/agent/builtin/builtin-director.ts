import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  BUILTIN_DIRECTOR,
  type BuiltinDirectorConfig,
  type AgentChannelAvailability,
  type BuiltinProviderAccount,
} from '@linetest/contracts';
import { defaultBundledAdaptersDir } from '../acp/agent-adapters.js';
import {
  builtinModel,
  readBuiltinCatalog,
  type BuiltinCatalog,
} from './builtin-provider-catalog.js';

/* 目录和许可必须来自同一份随包 Worker，外部 Pi 适配器损坏不影响内置导演。 */
export function builtinFiles(adaptersDir: string | null | undefined = defaultBundledAdaptersDir()) {
  if (!adaptersDir) return;
  const root = join(dirname(adaptersDir), 'builtin-worker');
  const entryPath = join(root, 'worker-entry.mjs');
  const notices = join(root, 'THIRD_PARTY_NOTICES.txt');
  const catalog = readBuiltinCatalog(join(root, 'provider-catalog.json'));
  if (
    catalog &&
    [entryPath, notices].every((path) => statSync(path, { throwIfNoEntry: false })?.isFile())
  )
    return { entryPath, catalog, notices };
}

/** 内置导演无需安装本机 CLI；模型 Key 与随包资源分别诊断。 */
export function builtinAvailability(
  config: BuiltinDirectorConfig | undefined,
  filesPresent: boolean,
  accounts: readonly BuiltinProviderAccount[] = [],
): AgentChannelAvailability {
  const configured = accounts.length ? accounts.some((a) => a.enabled && a.apiKey) : config?.apiKey;
  const status = !filesPresent ? 'missing_bundle' : configured ? 'ready' : 'missing_key';
  return {
    id: 'builtin',
    agent: BUILTIN_DIRECTOR,
    cliCommand: 'worker-entry.mjs',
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
