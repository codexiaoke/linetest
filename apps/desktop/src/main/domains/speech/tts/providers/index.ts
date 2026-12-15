import type { SpeechDriverKind } from '@linetest/contracts';
import { azureProvider } from './azure.js';
import { customHttpProvider } from './custom-http.js';
import { dashscopeProvider } from './dashscope.js';
import { doubaoProvider } from './doubao.js';
import { elevenlabsProvider } from './elevenlabs.js';
import { fishAudioProvider } from './fish-audio.js';
import { googleTtsProvider } from './google-tts.js';
import { localModelRequest } from './local-model.js';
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
  local_model: {
    driver: 'local_model',
    endpointOrigin: () => undefined,
    isConfigured: (profile) => Boolean(profile.localModelId?.trim()),
    async synthesize(req, { deps }) {
      if (!deps.localModelSynthesizer) throw new SpeechGatewayError('本地离线配音引擎未就绪');
      return deps.localModelSynthesizer(localModelRequest(req));
    },
  },
};

/** 按驱动类型查找对应的语音合成实现。 */
export function getSpeechProvider(driver: SpeechDriverKind): SpeechProvider {
  return SPEECH_PROVIDERS[driver];
}
