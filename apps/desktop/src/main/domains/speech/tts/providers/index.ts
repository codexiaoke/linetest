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
import { systemSayProvider } from './system-say.js';
import type { SpeechProvider } from './types.js';

/** 11 种内置配音驱动声明式注册表，供网关合成、端点归属及摘要校验共用。 */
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
  system_say: systemSayProvider,
  custom_http: customHttpProvider,
};

/** 按驱动类型查找对应的语音合成实现。 */
export function getSpeechProvider(driver: SpeechDriverKind): SpeechProvider {
  return SPEECH_PROVIDERS[driver];
}
