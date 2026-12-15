import type { SpeechProfile } from '@linetest/contracts';
import { postRequest } from './http-client.js';
import {
  endpoint,
  httpEndpointOrigin,
  responseBytes,
  SpeechGatewayError,
  textValue,
  voiceLanguage,
  type SpeechProvider,
} from './types.js';

const XML_ENTITIES: Record<string, string> = {
  '<': '&lt;',
  '>': '&gt;',
  '&': '&amp;',
  '"': '&quot;',
  "'": '&apos;',
};

function isValidXmlChar(cp: number): boolean {
  if (cp === 0x09 || cp === 0x0a || cp === 0x0d) return true;
  if (cp >= 0x20 && cp <= 0xd7ff) return true;
  if (cp >= 0xe000 && cp <= 0xfffd) return true;
  return cp >= 0x10000 && cp <= 0x10ffff;
}

/** 按 XML 1.0 Char 产生式过滤非法控制字符与孤立代理项，再转义实体字符。 */
function escapeXml(value: string): string {
  let out = '';
  for (const ch of value) {
    const cp = ch.codePointAt(0);
    if (cp === undefined || !isValidXmlChar(cp)) continue;
    out += XML_ENTITIES[ch] ?? ch;
  }
  return out;
}

function azureBaseUrl(profile: SpeechProfile): string | undefined {
  const region = profile.region?.trim();
  if (textValue(profile.baseUrl)) return profile.baseUrl;
  if (!region || !/^[a-z\d]+$/i.test(region)) return undefined;
  return `https://${region}.tts.speech.microsoft.com`;
}

export const azureProvider: SpeechProvider = {
  driver: 'azure_speech',
  endpointOrigin: (profile) => httpEndpointOrigin(azureBaseUrl(profile)),
  isConfigured: (profile) =>
    Boolean(textValue(profile.apiKey) && (textValue(profile.baseUrl) || textValue(profile.region))),
  async synthesize(req, { fetchImpl }) {
    const { text, profile, voice, speed, signal } = req;
    const baseUrl = azureBaseUrl(profile);
    if (!baseUrl) throw new SpeechGatewayError('请配置有效的 Azure Speech 区域');
    const url = endpoint(baseUrl, undefined, '/cognitiveservices/v1');
    const language = profile.language || voiceLanguage(voice) || 'zh-CN';
    const name = voice || 'zh-CN-XiaoxiaoNeural';
    const percent = Math.round((speed - 1) * 1000) / 10;
    const rate = (percent >= 0 ? '+' : '') + percent + '%';
    const ssml =
      `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${escapeXml(language)}">` +
      `<voice name="${escapeXml(name)}"><prosody rate="${rate}">${escapeXml(text)}</prosody></voice></speak>`;
    const response = await postRequest(fetchImpl, {
      url,
      body: ssml,
      headers: {
        'Content-Type': 'application/ssml+xml',
        'User-Agent': 'Linetest',
        'Ocp-Apim-Subscription-Key': profile.apiKey ?? '',
        'X-Microsoft-OutputFormat': 'riff-24khz-16bit-mono-pcm',
      },
      signal,
    });
    return { wav: await responseBytes(response) };
  },
};
