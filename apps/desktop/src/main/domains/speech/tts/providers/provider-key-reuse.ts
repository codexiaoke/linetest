import {
  BuiltinProviderAccountSchema,
  IdSchema,
  SPEECH_DRIVER_LABELS,
  type BuiltinProviderAccount,
  type SpeechProfile,
} from '@linetest/contracts';

/** 云端识别固定使用厂商语音根地址，不能拼接导演账号的聊天请求路径。 */
export const CLOUD_ASR_PRESETS = {
  dashscope: {
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    asrModel: 'qwen3-asr-flash',
  },
  siliconflow: {
    baseUrl: 'https://api.siliconflow.cn/v1',
    asrModel: 'FunAudioLLM/SenseVoiceSmall',
  },
  groq: {
    baseUrl: 'https://api.groq.com/openai/v1',
    asrModel: 'whisper-large-v3-turbo',
  },
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    asrModel: 'gpt-4o-mini-transcribe',
  },
} as const;

type ReuseInput = {
  accounts: readonly BuiltinProviderAccount[];
  providerAccountId: string;
  target: 'tts' | 'asr';
  existingProfiles: readonly SpeechProfile[];
  profileId?: string | undefined;
};

type CloudAsrPatch = {
  enabled: true;
  settings: { apiKey: string; baseUrl: string; asrModel: string };
};

function canonicalProvider(provider: string) {
  switch (provider) {
    case 'aliyun':
    case 'alibaba':
    case 'alibaba-cn':
    case 'bailian':
    case 'qwen':
      return 'dashscope';
    case 'volcengine':
    case 'ark':
      return 'doubao';
    case 'minimax-cn':
      return 'minimax';
    case 'dashscope':
    case 'openai':
    case 'doubao':
    case 'minimax':
    case 'groq':
    case 'siliconflow':
      return provider;
    default:
      throw new Error('该厂商不支持复用语音服务密钥');
  }
}

type Provider = ReturnType<typeof canonicalProvider>;

/** 同名账号也可以指定第三方网关。仅接受已知官方来源，不把网关密钥改发给其他主机。 */
function verifySource(provider: Provider, baseUrl?: string) {
  if (!baseUrl) return;
  const origin = new URL(baseUrl).origin;
  if (provider === 'minimax' && origin === 'https://api.minimaxi.com') return origin;
  const official =
    provider === 'doubao'
      ? 'https://ark.cn-beijing.volces.com'
      : provider === 'minimax'
        ? 'https://api.minimax.io'
        : new URL(CLOUD_ASR_PRESETS[provider].baseUrl).origin;
  if (origin !== official) throw new Error('自定义接口的密钥不能复用到厂商语音服务');
  return origin;
}

function authorizedAccount({ accounts, providerAccountId }: ReuseInput) {
  const matches = accounts.filter(({ id }) => id === providerAccountId);
  const [account] = matches;
  if (!account) throw new Error('找不到指定的内置导演账号');
  if (matches.length !== 1) throw new Error('内置导演账号标识重复，请检查账号配置');
  if (account.enabled !== true) throw new Error('指定的内置导演账号已停用');
  if (!account.apiKey?.trim()) throw new Error('指定的内置导演账号尚未配置密钥');
  const parsed = BuiltinProviderAccountSchema.safeParse(account);
  if (!parsed.success || !parsed.data.apiKey) throw new Error('内置导演账号的接口地址或密钥无效');
  const provider = canonicalProvider(parsed.data.provider);
  const origin =
    verifySource(provider, parsed.data.baseUrl) ??
    (parsed.data.provider === 'minimax-cn' ? 'https://api.minimaxi.com' : undefined);
  return { provider, origin, apiKey: parsed.data.apiKey };
}

/** 新档只用应用内置的公开标识和名称，绝不复制账号名称、模型名或自定义路径。 */
function speechDefaults(
  provider: Provider,
  origin?: string,
): Pick<SpeechProfile, 'driver' | 'site' | 'baseUrl'> {
  switch (provider) {
    case 'dashscope':
      return { driver: 'dashscope_cosyvoice' };
    case 'openai':
      return { driver: 'openai_compat', baseUrl: CLOUD_ASR_PRESETS.openai.baseUrl };
    case 'doubao':
      // 现有 V3 驱动使用 X-Api-Key，无需为旧版接口伪造 appId 或 accessToken。
      return { driver: 'doubao_tts' };
    case 'minimax':
      // 内置导演 minimax 默认使用海外站，避免保存新档时自动切到国内站。
      return {
        driver: 'minimax_tts',
        site: origin === 'https://api.minimaxi.com' ? 'cn' : 'global',
      };
    default:
      throw new Error('该厂商不支持复用配音密钥');
  }
}

function newProfileId(driver: string, profiles: readonly SpeechProfile[]) {
  const ids = new Set(profiles.map(({ id }) => id));
  const base = 'speech-' + driver;
  let id = base;
  for (let i = 2; ids.has(id); i++) id = base + '-' + i;
  return id;
}

function reuseForProfile(
  input: ReuseInput,
  account: ReturnType<typeof authorizedAccount>,
): SpeechProfile {
  const { profileId, existingProfiles } = input;
  const defaults = speechDefaults(account.provider, account.origin);
  const { driver } = defaults;
  const id = profileId ?? newProfileId(driver, existingProfiles);
  if (!IdSchema.safeParse(id).success || id.includes(account.apiKey))
    throw new Error('配音配置档标识无效或含有密钥');
  const matches = existingProfiles.filter((profile) => profile.id === id);
  const [previous] = matches;
  if (!previous)
    return {
      ...defaults,
      id,
      name: SPEECH_DRIVER_LABELS[driver],
      enabled: true,
      apiKey: account.apiKey,
    };
  // 只更新明确选中的官方配置。自定义路径、旧版豆包鉴权和跨站点均需单独配置。
  if (matches.length !== 1 || previous.driver !== driver)
    throw new Error('目标配置档重复或与所选厂商不匹配');
  if (
    (previous.baseUrl && previous.baseUrl !== defaults.baseUrl) ||
    (driver === 'minimax_tts' && (previous.site ?? 'global') !== defaults.site) ||
    (driver === 'doubao_tts' && previous.accessToken)
  )
    throw new Error('目标配音配置档使用其他接口、站点或鉴权方式，请新建配置档');
  return { ...previous, apiKey: account.apiKey };
}

/** 只在主进程收到明确的账号和目标授权后调用。返回值含明文密钥，仅用于本机保存，禁止写入日志或快照。 */
export function resolveReusableSpeechKey(input: ReuseInput & { target: 'tts' }): SpeechProfile;
export function resolveReusableSpeechKey(input: ReuseInput & { target: 'asr' }): CloudAsrPatch;
export function resolveReusableSpeechKey(input: ReuseInput): SpeechProfile | CloudAsrPatch;
export function resolveReusableSpeechKey(input: ReuseInput): SpeechProfile | CloudAsrPatch {
  const account = authorizedAccount(input);
  if (input.target === 'tts') return reuseForProfile(input, account);
  if (input.target !== 'asr' || input.profileId !== undefined)
    throw new Error('请明确指定配音配置档或语音识别服务');
  const { provider, apiKey } = account;
  if (provider === 'doubao' || provider === 'minimax')
    throw new Error('该厂商不支持复用语音识别密钥');
  return { enabled: true, settings: { ...CLOUD_ASR_PRESETS[provider], apiKey } };
}
