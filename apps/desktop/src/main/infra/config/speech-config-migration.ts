import { SpeechProfileSchema, type AppConfig, type SpeechProfile } from '@linetest/contracts';
import { parseArgsString } from '../arg-parser.js';

/** 旧版插件设置中本地 MCP 语音条目的键名。 */
export const LEGACY_MCP_SPEECH_PLUGIN_ID = 'mcp_speech';

const MIGRATED_PROFILE_BASE_ID = 'migrated-mcp-speech';
const DEFAULT_MIGRATED_PROFILE_NAME = '本地克隆语音 (MCP)';
const DEFAULT_MCP_TOOL_NAME = 'generate_voiceover';
const DEFAULT_MCP_PROCESSING = 'clarity';
const DEFAULT_MCP_LANGUAGE = 'Chinese';

type JsonValue = NonNullable<SpeechProfile['extra']>[string];

/**
 * 旧版 `plugins.mcp_speech` 配置迁移结果：
 * - `noop`：不含旧字段，无需写盘；
 * - `cleaned`：旧字段为已停用空占位，已清理且无需新建配置档；
 * - `migrated`：已转为或复用到等价 `speechProfiles` 配置档，并移除旧字段避免凭据双存；
 * - `failed`：旧字段缺失必填项或格式异常，原配置完好保留，返回不含凭据的可见提示。
 */
export type LegacyMcpSpeechMigrationResult =
  | { readonly status: 'noop'; readonly config: AppConfig }
  | { readonly status: 'cleaned'; readonly config: AppConfig }
  | {
      readonly status: 'migrated';
      readonly config: AppConfig;
      readonly profileId: string;
      readonly reusedExisting: boolean;
    }
  | { readonly status: 'failed'; readonly config: AppConfig; readonly warning: string };

interface NormalizedMcpIdentity {
  readonly command: string;
  readonly args: readonly string[];
  readonly toolName: string;
  readonly processing: string;
  readonly language: string;
  readonly seed: number | undefined;
  readonly voice: string;
}

function fail(config: AppConfig, reason: string): LegacyMcpSpeechMigrationResult {
  return {
    status: 'failed',
    config,
    warning: `旧版「本地 MCP 语音」配置${reason}，未能自动迁移，原配置已保留。请前往「设置 → 配音」重新添加并配置「本地克隆语音 (MCP)」。`,
  };
}

function isEmptyJsonValue(value: JsonValue | undefined): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function parseOptionalString(
  raw: JsonValue | undefined,
  fieldLabel: string,
): { ok: true; value: string | undefined } | { ok: false; reason: string } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (typeof raw !== 'string') return { ok: false, reason: `字段「${fieldLabel}」格式无效` };
  const trimmed = raw.trim();
  return { ok: true, value: trimmed || undefined };
}

function parseOptionalArgs(
  raw: JsonValue | undefined,
):
  | { ok: true; stored: string | string[] | undefined; argv: readonly string[] }
  | { ok: false; reason: string } {
  if (raw === undefined || raw === null) return { ok: true, stored: undefined, argv: [] };
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return { ok: true, stored: trimmed || undefined, argv: parseArgsString(trimmed) };
  }
  if (Array.isArray(raw) && raw.every((item): item is string => typeof item === 'string')) {
    return { ok: true, stored: raw.length ? [...raw] : undefined, argv: raw };
  }
  return { ok: false, reason: '启动参数（args）格式无效' };
}

function parseOptionalSeed(
  raw: JsonValue | undefined,
): { ok: true; value: number | undefined } | { ok: false; reason: string } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { ok: true, value: undefined };
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed)) return { ok: false, reason: '随机种子（seed）须为整数' };
    return { ok: true, value: parsed };
  }
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw)) return { ok: false, reason: '随机种子（seed）须为整数' };
    return { ok: true, value: raw };
  }
  return { ok: false, reason: '随机种子（seed）须为整数' };
}

function readNormalizedArgs(raw: JsonValue | undefined): readonly string[] | undefined {
  if (raw === undefined || raw === null) return [];
  if (typeof raw === 'string') return parseArgsString(raw.trim());
  if (Array.isArray(raw) && raw.every((item): item is string => typeof item === 'string')) {
    return raw;
  }
  return undefined;
}

function readNormalizedSeed(raw: JsonValue | undefined): number | undefined {
  if (typeof raw === 'number') return Number.isSafeInteger(raw) ? raw : undefined;
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Number(raw.trim());
    return Number.isSafeInteger(parsed) ? parsed : undefined;
  }
  return undefined;
}

function trimmedExtra(extra: SpeechProfile['extra'], key: string): string | undefined {
  const value = extra?.[key];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function extractMcpIdentity(profile: SpeechProfile): NormalizedMcpIdentity | undefined {
  if (profile.driver !== 'mcp_speech') return undefined;
  const extra = profile.extra;
  const command = trimmedExtra(extra, 'command');
  if (!command) return undefined;
  const args = readNormalizedArgs(extra?.args);
  if (!args) return undefined;
  return {
    command,
    args,
    toolName: trimmedExtra(extra, 'toolName') ?? DEFAULT_MCP_TOOL_NAME,
    processing: trimmedExtra(extra, 'processing') ?? DEFAULT_MCP_PROCESSING,
    language: profile.language?.trim() || trimmedExtra(extra, 'language') || DEFAULT_MCP_LANGUAGE,
    seed: readNormalizedSeed(extra?.seed),
    voice: profile.voice?.trim() || trimmedExtra(extra, 'voice') || '',
  };
}

function isSameMcpIdentity(a: NormalizedMcpIdentity, b: NormalizedMcpIdentity): boolean {
  return (
    a.command === b.command &&
    a.toolName === b.toolName &&
    a.processing === b.processing &&
    a.language === b.language &&
    a.seed === b.seed &&
    a.voice === b.voice &&
    a.args.length === b.args.length &&
    a.args.every((item, index) => item === b.args[index])
  );
}

function nextMigratedProfileId(existing: readonly SpeechProfile[]): string {
  const taken = new Set(existing.map((profile) => profile.id));
  if (!taken.has(MIGRATED_PROFILE_BASE_ID)) return MIGRATED_PROFILE_BASE_ID;
  for (let suffix = 2; ; suffix++) {
    const candidate = `${MIGRATED_PROFILE_BASE_ID}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function withoutLegacyMcpPlugin(plugins: AppConfig['plugins']): AppConfig['plugins'] {
  const next: AppConfig['plugins'] = {};
  for (const [id, entry] of Object.entries(plugins)) {
    if (id !== LEGACY_MCP_SPEECH_PLUGIN_ID) next[id] = entry;
  }
  return next;
}

const KNOWN_LEGACY_KEYS = new Set([
  'command',
  'args',
  'toolName',
  'processing',
  'language',
  'voice',
  'seed',
  'name',
]);

interface ParsedLegacyMcpSettings {
  readonly command: string;
  readonly storedArgs: string | string[] | undefined;
  readonly argv: readonly string[];
  readonly toolName: string | undefined;
  readonly processing: string | undefined;
  readonly language: string | undefined;
  readonly voice: string | undefined;
  readonly name: string | undefined;
  readonly seed: number | undefined;
  readonly identity: NormalizedMcpIdentity;
}

const OPTIONAL_STRING_FIELDS = [
  ['toolName', '工具名'],
  ['processing', '音频处理'],
  ['language', '朗读语言'],
  ['voice', '音色'],
  ['name', '配置名称'],
] as const;

function parseLegacyMcpSettings(
  settings: Readonly<Record<string, JsonValue>>,
): { ok: true; value: ParsedLegacyMcpSettings } | { ok: false; reason: string } {
  const commandRes = parseOptionalString(settings.command, '启动命令');
  if (!commandRes.ok) return commandRes;
  if (!commandRes.value) return { ok: false, reason: '缺少启动命令（command）' };

  const argsRes = parseOptionalArgs(settings.args);
  if (!argsRes.ok) return argsRes;

  const strings: Partial<Record<(typeof OPTIONAL_STRING_FIELDS)[number][0], string | undefined>> =
    {};
  for (const [key, label] of OPTIONAL_STRING_FIELDS) {
    const res = parseOptionalString(settings[key], label);
    if (!res.ok) return res;
    strings[key] = res.value;
  }

  const seedRes = parseOptionalSeed(settings.seed);
  if (!seedRes.ok) return seedRes;

  return {
    ok: true,
    value: {
      command: commandRes.value,
      storedArgs: argsRes.stored,
      argv: argsRes.argv,
      toolName: strings.toolName,
      processing: strings.processing,
      language: strings.language,
      voice: strings.voice,
      name: strings.name,
      seed: seedRes.value,
      identity: {
        command: commandRes.value,
        args: argsRes.argv,
        toolName: strings.toolName || DEFAULT_MCP_TOOL_NAME,
        processing: strings.processing || DEFAULT_MCP_PROCESSING,
        language: strings.language || DEFAULT_MCP_LANGUAGE,
        seed: seedRes.value,
        voice: strings.voice ?? '',
      },
    },
  };
}

function buildMigratedExtra(
  parsed: ParsedLegacyMcpSettings,
  settings: Readonly<Record<string, JsonValue>>,
): Record<string, JsonValue> {
  const extra: Record<string, JsonValue> = { command: parsed.command };
  if (parsed.storedArgs !== undefined) extra.args = parsed.storedArgs;
  if (parsed.toolName !== undefined) extra.toolName = parsed.toolName;
  if (parsed.processing !== undefined) extra.processing = parsed.processing;
  if (parsed.seed !== undefined) extra.seed = parsed.seed;
  for (const [key, value] of Object.entries(settings)) {
    if (!KNOWN_LEGACY_KEYS.has(key) && !isEmptyJsonValue(value)) extra[key] = value;
  }
  return extra;
}

/**
 * 将旧版 `plugins.mcp_speech` 幂等迁移到 `speechProfiles`（driver: `mcp_speech`）。
 * 迁移成功后移除旧字段，保证同一份启动参数与潜在凭据不在 `config.json` 中双份残留；
 * 任一字段校验失败时绝不删除原字段，并输出不含凭据的可见提示。
 */
export function migrateLegacyMcpSpeechConfig(config: AppConfig): LegacyMcpSpeechMigrationResult {
  const legacy = config.plugins[LEGACY_MCP_SPEECH_PLUGIN_ID];
  if (!legacy) return { status: 'noop', config };

  const settings = legacy.settings;
  const hasAnyValue = Object.values(settings).some((value) => !isEmptyJsonValue(value));
  if (!legacy.enabled && !hasAnyValue) {
    return {
      status: 'cleaned',
      config: { ...config, plugins: withoutLegacyMcpPlugin(config.plugins) },
    };
  }

  const parsedRes = parseLegacyMcpSettings(settings);
  if (!parsedRes.ok) return fail(config, parsedRes.reason);
  const parsed = parsedRes.value;

  // 旧链路在不存在已启用默认配置档且旧插件处于启用态时，由 plugins.mcp_speech 实际接管配音。
  const hasActiveEnabledProfile = config.speechProfiles.some(
    (profile) => profile.enabled && profile.id === config.activeSpeechProfileId,
  );
  const wasActiveLegacySource = legacy.enabled && !hasActiveEnabledProfile;

  const equivalent = config.speechProfiles.find((profile) => {
    const identity = extractMcpIdentity(profile);
    return identity ? isSameMcpIdentity(identity, parsed.identity) : false;
  });

  const nextPlugins = withoutLegacyMcpPlugin(config.plugins);
  if (equivalent) {
    return {
      status: 'migrated',
      profileId: equivalent.id,
      reusedExisting: true,
      config: {
        ...config,
        plugins: nextPlugins,
        activeSpeechProfileId:
          wasActiveLegacySource && equivalent.enabled
            ? equivalent.id
            : config.activeSpeechProfileId,
      },
    };
  }

  const parsedProfile = SpeechProfileSchema.safeParse({
    id: nextMigratedProfileId(config.speechProfiles),
    name: (parsed.name ?? DEFAULT_MIGRATED_PROFILE_NAME).slice(0, 80),
    driver: 'mcp_speech',
    enabled: legacy.enabled,
    ...(parsed.voice ? { voice: parsed.voice } : {}),
    ...(parsed.language ? { language: parsed.language } : {}),
    extra: buildMigratedExtra(parsed, settings),
  });
  if (!parsedProfile.success) return fail(config, '字段校验未通过');

  return {
    status: 'migrated',
    profileId: parsedProfile.data.id,
    reusedExisting: false,
    config: {
      ...config,
      plugins: nextPlugins,
      speechProfiles: [...config.speechProfiles, parsedProfile.data],
      activeSpeechProfileId: wasActiveLegacySource
        ? parsedProfile.data.id
        : config.activeSpeechProfileId,
    },
  };
}
