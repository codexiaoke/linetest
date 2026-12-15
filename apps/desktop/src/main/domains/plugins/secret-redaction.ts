import { parseArgsString } from '../../infra/arg-parser.js';
import { MCP_SPEECH_PLUGIN_ID, stringSetting, type StoredPlugins } from './plugin-ids.js';

const REDACTED = '[REDACTED]';
const SECRET_SETTING = /api[-_]?key|token|secret/i;
const SECRET_ARGUMENT = /^(?:--(?:api[-_]?key|token|secret)|-k)(?:=(.*))?$/is;

function settingSecrets(value: unknown, sensitive = false): string[] {
  if (typeof value === 'string') return sensitive && value.trim() ? [value.trim()] : [];
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, child]) =>
      settingSecrets(child, sensitive || SECRET_SETTING.test(key)),
    );
  }
  return [];
}

function legacyMcpArgSecrets(plugins: StoredPlugins): string[] {
  const args = parseArgsString(stringSetting(plugins[MCP_SPEECH_PLUGIN_ID]?.settings, 'args'));
  const secrets: string[] = [];
  for (const [index, arg] of args.entries()) {
    const match = SECRET_ARGUMENT.exec(arg);
    if (!match) continue;
    const secret = match[1] ?? args[index + 1];
    if (secret) secrets.push(secret);
  }
  return secrets;
}

/** 构造插件凭据脱敏函数，先匹配较长凭据并支持对已替换文本幂等再处理。 */
export function createSecretRedactor(plugins: StoredPlugins): (text: string) => string {
  const secrets = [
    ...Object.values(plugins).flatMap(({ settings }) => settingSecrets(settings)),
    ...legacyMcpArgSecrets(plugins),
  ];
  if (!secrets.length) return (text) => text;
  const terms = [...new Set([REDACTED, ...secrets])]
    .sort((a, b) => b.length - a.length)
    .map((secret) => secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(terms.join('|'), 'g');
  return (text) => text.replace(pattern, () => REDACTED);
}
