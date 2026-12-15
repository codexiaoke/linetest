import {
  IdSchema,
  SpeechProfileSchema,
  UNCONFIGURED_SPEECH_ENGINE,
  type AppConfig,
  type SpeechProfile,
  type SpeechProfileSummary,
} from '@linetest/contracts';
import { McpSpeechPool } from './mcp-speech-pool.js';
import {
  canExposeSpeechProfileToAcp,
  hasSpeechExtraSecrets,
  speechProfileEndpointOrigin,
  SpeechGatewayError,
  summarizeBaseUrl,
  summarizeSpeechProfile,
  summarizeSpeechProfileForAcp,
  synthesizeWithSpeechGateway,
  type SpeechGatewayDependencies,
} from './speech-gateway.js';
import type { GenerateNarrationOptions, TtsSynthesizer } from './tts-service.js';

const defaultSpeechSample = '你好，这是 Linetest 语音配置试听效果。';

type SpeechExtra = NonNullable<SpeechProfile['extra']>;

function mergeSpeechExtra(previous: SpeechExtra, input: SpeechExtra): SpeechExtra {
  const fields = new Map(Object.entries(input));
  for (const [key, old] of Object.entries(previous)) {
    const value = fields.get(key);
    const oldObject = old && typeof old === 'object' && !Array.isArray(old) ? old : undefined;
    if (oldObject && value && typeof value === 'object' && !Array.isArray(value)) {
      fields.set(key, mergeSpeechExtra(oldObject, value));
    } else if (value === undefined || (typeof value === 'string' && !value.trim())) {
      fields.set(key, old);
    }
  }
  return Object.fromEntries(fields);
}

/** 设置页只持有脱敏摘要，编辑时空白凭据保留当前值，非空字段按项替换。 */
function retainSpeechSecrets(previous: SpeechProfile, input: SpeechProfile): SpeechProfile {
  const headers = new Map(
    Object.entries(previous.headers ?? {}).map(([key, value]) => [
      key.toLowerCase(),
      [key, value] as const,
    ]),
  );
  for (const [key, value] of Object.entries(input.headers ?? {})) {
    if (value.trim()) headers.set(key.toLowerCase(), [key, value]);
    else headers.delete(key.toLowerCase());
  }
  return SpeechProfileSchema.parse({
    ...input,
    apiKey: input.apiKey?.trim() ? input.apiKey : previous.apiKey,
    accessToken: input.accessToken?.trim() ? input.accessToken : previous.accessToken,
    headers: headers.size ? Object.fromEntries(headers.values()) : undefined,
    bodyTemplate: input.bodyTemplate?.trim() ? input.bodyTemplate : previous.bodyTemplate,
    extra: input.extra ? mergeSpeechExtra(previous.extra ?? {}, input.extra) : previous.extra,
  });
}

function comparableSpeechUrl(value: string | undefined) {
  const text = value?.trim();
  const url = text ? URL.parse(text) : null;
  if (!url) return text || undefined;
  url.hash = '';
  return url.href;
}

function updateMcpSpeechProfile(
  previous: SpeechProfile,
  input: SpeechProfile,
  preserve: boolean,
): SpeechProfile | undefined {
  if (previous.driver !== 'mcp_speech') return undefined;
  const prevCommand =
    typeof previous.extra?.command === 'string' ? previous.extra.command.trim() : '';
  const nextCommand = typeof input.extra?.command === 'string' ? input.extra.command.trim() : '';
  const commandChanged = Boolean(nextCommand) && nextCommand !== prevCommand;
  if (!commandChanged || !hasSpeechExtraSecrets(previous)) return undefined;
  const nextArgs = input.extra?.args;
  const suppliedArgs =
    (typeof nextArgs === 'string' && nextArgs.trim().length > 0) ||
    (Array.isArray(nextArgs) && nextArgs.length > 0);
  if (preserve && !suppliedArgs) {
    throw new Error('修改本地 MCP 启动命令后请重新填写含凭据的参数');
  }
  return input;
}

function hasSpeechAddressChanged(previous: SpeechProfile, next: SpeechProfile): boolean {
  // 仅内置站点互切豁免来源变化。手填地址即使与官方同源，也必须经过完整地址绑定检查。
  const officialSites =
    next.driver === 'minimax_tts' && !previous.baseUrl?.trim() && !next.baseUrl?.trim();
  const originChanged =
    !officialSites && speechProfileEndpointOrigin(previous) !== speechProfileEndpointOrigin(next);
  const urlChanged = comparableSpeechUrl(previous.baseUrl) !== comparableSpeechUrl(next.baseUrl);
  const regionChanged =
    (previous.region?.trim().toLowerCase() || undefined) !==
    (next.region?.trim().toLowerCase() || undefined);
  return originChanged || urlChanged || regionChanged;
}

function hasSuppliedCredentials(input: SpeechProfile, headers: Record<string, string>): boolean {
  return Boolean(input.apiKey?.trim() || input.accessToken?.trim() || Object.keys(headers).length);
}

/** 同一请求目的地或同厂商内置站点间可复用旧凭据；摘要原样回填代表保留原完整地址。 */
export function updateSpeechProfile(
  previous: SpeechProfile,
  input: SpeechProfile,
  preserve: boolean,
) {
  if (previous.driver !== input.driver) throw new Error('已有语音配置不能更换服务驱动，请新建配置');
  const mcpUpdated = updateMcpSpeechProfile(previous, input, preserve);
  if (mcpUpdated) return mcpUpdated;
  const summaryUrl = summarizeBaseUrl(previous.baseUrl);
  const next =
    summaryUrl !== undefined && input.baseUrl?.trim() === summaryUrl
      ? { ...input, baseUrl: previous.baseUrl }
      : input;
  const addressChanged = hasSpeechAddressChanged(previous, next);
  if (!addressChanged && preserve) return retainSpeechSecrets(previous, next);
  const headers = Object.fromEntries(
    Object.entries(next.headers ?? {}).filter(([, value]) => value.trim()),
  );
  if (addressChanged && preserve && !hasSuppliedCredentials(next, headers)) {
    throw new Error('修改语音服务地址或区域后请重新填写密钥或请求头');
  }
  return { ...next, headers: Object.keys(headers).length ? headers : undefined };
}

/** 保存（新增或编辑）语音配置档后的全局配置；编辑时按 `updateSpeechProfile` 规则保留或要求重填凭据。 */
export function withSavedSpeechProfile(
  config: AppConfig,
  input: SpeechProfile,
  preserveSecret: boolean,
): { config: AppConfig; profile: SpeechProfile } {
  const previous = config.speechProfiles.find(({ id }) => id === input.id);
  if (!previous && input.driver === 'minimax_tts' && !input.site) input = { ...input, site: 'cn' };
  const profile = previous ? updateSpeechProfile(previous, input, preserveSecret) : input;
  const speechProfiles = previous
    ? config.speechProfiles.map((item) => (item.id === profile.id ? profile : item))
    : [...config.speechProfiles, profile];
  // 只有首次新增启用配置时自动选中，保留创作者主动清除默认配置后的选择。
  const activate =
    !config.speechProfiles.length && profile.enabled && !config.activeSpeechProfileId;
  return {
    config: { ...config, speechProfiles, ...(activate && { activeSpeechProfileId: profile.id }) },
    profile,
  };
}

/** 删除语音配置档后的全局配置；删除的是默认档时清空默认选择。 */
export function withoutSpeechProfile(
  config: AppConfig,
  profileId: string,
): { config: AppConfig; deleted: SpeechProfile | undefined } {
  const deleted = config.speechProfiles.find(({ id }) => id === profileId);
  const next = {
    ...config,
    speechProfiles: config.speechProfiles.filter(({ id }) => id !== profileId),
  };
  if (next.activeSpeechProfileId === profileId) next.activeSpeechProfileId = null;
  return { config: next, deleted };
}

export interface SpeechServiceOptions {
  /** 每次调用都读取最新的全局配置，配置档凭据只在主进程内使用。 */
  config: () => Pick<AppConfig, 'speechProfiles' | 'activeSpeechProfileId'>;
  /** 宿主退出时中止试听。 */
  shutdown: AbortSignal;
  pluginFetch?: typeof fetch;
  /** 试听与旁白共用网关，测试可注入网络或本机合成替身。 */
  speechGateway?: SpeechGatewayDependencies;
  ttsSynthesizer?: TtsSynthesizer;
  /** 离线配音由宿主提供运行时，试听与旁白共用同一个入口。 */
  localModelSynthesizer?: SpeechGatewayDependencies['localModelSynthesizer'];
  /** 模型移除后，设置和导演应同时看见当前配置不可用。 */
  localModelStatus?: (profile: SpeechProfile) => {
    configured: boolean;
    supportsTimestamps: boolean;
  };
}

/**
 * 宿主级配音服务：解析语音配置档、复用长驻本地 MCP 语音子进程、提供设置页试听，
 * 并向智能体工具只暴露脱敏摘要。配置档变更或宿主退出时须调用 `disposeMcpClient` 释放子进程。
 */
export class SpeechService {
  private preview: { profileId: string; abort: AbortController } | undefined;
  private readonly mcpPool = new McpSpeechPool();
  constructor(private readonly options: SpeechServiceOptions) {}

  requireProfile(id: string) {
    const profile = this.options.config().speechProfiles.find((entry) => entry.id === id);
    if (!profile) throw new Error('找不到指定的语音配置档，请用户在「设置 → 配音」中检查。');
    return profile;
  }
  activeProfile() {
    const { speechProfiles, activeSpeechProfileId } = this.options.config();
    return speechProfiles.find(({ id, enabled }) => enabled && id === activeSpeechProfileId);
  }
  /** 回收长驻本地 MCP 语音子进程，配置变更或宿主退出时释放底层模型进程。 */
  disposeMcpClient() {
    this.mcpPool.disposeAll();
  }
  gateway(): SpeechGatewayDependencies {
    const { localModelSynthesizer } = this.options;
    return {
      mcpSynthesizer: this.mcpPool.synthesize,
      ...(localModelSynthesizer && { localModelSynthesizer }),
      ...(this.options.pluginFetch ? { fetch: this.options.pluginFetch } : {}),
      ...this.options.speechGateway,
    };
  }
  /** 未指定配置档时只使用默认档或显式注入的合成器，缺失配置由合成入口统一报错。 */
  narrationOptions(
    {
      profileId,
      voice,
      speed,
    }: { profileId?: string | undefined; voice?: string | undefined; speed?: number | undefined },
    signal: AbortSignal,
  ) {
    const options: GenerateNarrationOptions = {
      voice,
      signal,
      gateway: this.gateway(),
      ...(speed !== undefined && { speed }),
    };
    if (profileId === undefined && this.options.ttsSynthesizer)
      return { options, synthesizer: this.options.ttsSynthesizer };
    const profile = profileId === undefined ? this.activeProfile() : this.requireProfile(profileId);
    if (profile && !profile.enabled)
      throw new Error('指定的语音配置档已停用，请用户在「设置 → 配音」中启用。');
    if (profile) return { options: { ...options, profile } };
    return { options };
  }
  /** 独立于作品的只读试听，只返回经网关校验的 WAV 字节或失败原因码；示例文本为 NUL 时取消该配置正在进行的试听。 */
  async previewProfile(rawProfileId: unknown, rawSampleText?: unknown) {
    const profileId = IdSchema.parse(rawProfileId);
    // NUL 不是朗读文本，经既有试听入口取消指定配置的请求。
    if (rawSampleText === '\0') {
      if (this.preview?.profileId === profileId) this.preview.abort.abort();
      throw new Error('已停止试听');
    }
    const profile = this.requireProfile(profileId);
    if (rawSampleText !== undefined && typeof rawSampleText !== 'string')
      throw new Error('试听示例必须是文本');
    const text = Array.from(rawSampleText?.trim().slice(0, 400) ?? '')
      .slice(0, 200)
      .join('');
    this.preview?.abort.abort();
    const preview = { profileId, abort: new AbortController() };
    this.preview = preview;
    const signal = AbortSignal.any([this.options.shutdown, preview.abort.signal]);
    try {
      const { wav } = await synthesizeWithSpeechGateway(
        { profile, text: text || defaultSpeechSample, signal },
        this.gateway(),
      );
      return { mimeType: 'audio/wav' as const, bytes: new Uint8Array(wav) };
    } catch (error) {
      if (error instanceof SpeechGatewayError) return { reason: error.reason };
      throw error;
    } finally {
      if (this.preview === preview) this.preview = undefined;
    }
  }
  /** 设置与导演沿用各自的脱敏规则，仅共享本机模型可用性。 */
  summary(profile: SpeechProfile, acpProfiles?: readonly SpeechProfile[]) {
    const summary = acpProfiles
      ? summarizeSpeechProfileForAcp(profile, acpProfiles)
      : summarizeSpeechProfile(profile);
    if (profile.driver !== 'local_model' || !this.options.localModelStatus) return summary;
    return { ...summary, ...this.options.localModelStatus(profile) };
  }

  /** 向智能体公开的当前配音引擎摘要；不可安全公开的配置档只显示通用名称。 */
  engineSummary(): { provider: string; label: string; configured: boolean } {
    if (this.options.ttsSynthesizer)
      return { provider: 'injected', label: '自定义测试配音', configured: true };
    const profile = this.activeProfile();
    if (profile) {
      const profiles = this.options.config().speechProfiles;
      const { name, driver, configured } = canExposeSpeechProfileToAcp(profile, profiles)
        ? this.summary(profile, profiles)
        : { ...this.summary(profile), name: '本机语音配置' };
      return { provider: driver, label: name, configured };
    }
    return UNCONFIGURED_SPEECH_ENGINE;
  }
  /** 向智能体公开的配置档列表：严格跨档脱敏，只列出可安全公开的配置档。 */
  acpProfiles(): { profiles: SpeechProfileSummary[]; activeProfileId: string | null } {
    const { speechProfiles, activeSpeechProfileId } = this.options.config();
    const profiles = speechProfiles
      .filter((profile) => canExposeSpeechProfileToAcp(profile, speechProfiles))
      .map((profile) => this.summary(profile, speechProfiles));
    return {
      profiles,
      activeProfileId: profiles.find(({ id }) => id === activeSpeechProfileId)?.id ?? null,
    };
  }
}
