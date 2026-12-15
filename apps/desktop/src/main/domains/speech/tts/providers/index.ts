import type { SpeechDriverKind } from '@linetest/contracts';
import { azureProvider } from './azure.js';
import { customHttpProvider } from './custom-http.js';
import { dashscopeProvider } from './dashscope.js';
import { doubaoProvider } from './doubao.js';
import { elevenlabsProvider } from './elevenlabs.js';
import { fishAudioProvider } from './fish-audio.js';
import { googleTtsProvider } from './google-tts.js';
import { mcpSpeechProvider } from './mcp-speech.js';
import { minimaxProvider } from './minimax.js';
import { openAiCompatProvider } from './openai-compat.js';
import { SpeechGatewayError, type SpeechProvider } from './types.js';

/** 内置配音驱动注册表，供网关合成、端点归属及摘要校验共用。 */
export const SPEECH_PROVIDERS: Readonly<Record<SpeechDriverKind, SpeechProvider>> = {
  openai_compat: openAiCompatProvider,
  doubao_tts: doubaoProvider,
  minimax_tts: minimaxProvider,
  dashscope_cosyvoice: dashscopeProvider,
  azure_speech: azureProvider,
  elevenlabs_tts: elevenlabsProvider,
  fish_audio: fishAudioProvider,
  google_tts: googleTtsProvider,
  mcp_speech: mcpSpeechProvider,
  custom_http: customHttpProvider,
  // 运行时接入前不得将离线配置报告为可用，也没有可复用密钥的网络端点。
  local_model: {
    driver: 'local_model',
    endpointOrigin: () => undefined,
    isConfigured: () => false,
    async synthesize() {
      throw new SpeechGatewayError('本地离线配音引擎尚未接入');
    },
  },
};

/** 按驱动类型查找对应的语音合成实现。 */
export function getSpeechProvider(driver: SpeechDriverKind): SpeechProvider {
  return SPEECH_PROVIDERS[driver];
}
