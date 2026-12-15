import type { SpeechProfile } from '@linetest/contracts';
import { McpSpeechClient, parseArgsString, type McpSpeechConfig } from '../mcp-speech-client.js';
import { SpeechGatewayError, textValue, type SpeechProvider } from './types.js';

function parseMcpArgs(rawArgs: unknown): string[] {
  if (Array.isArray(rawArgs) && rawArgs.every((arg): arg is string => typeof arg === 'string')) {
    return rawArgs;
  }
  return parseArgsString(textValue(rawArgs) ?? '');
}

function parseOptionalSeed(rawSeed: unknown): number | undefined {
  if (typeof rawSeed !== 'number' && !textValue(rawSeed)) return undefined;
  const seed = Number(rawSeed);
  return Number.isSafeInteger(seed) ? seed : undefined;
}

function resolveMcpVoice(profile: SpeechProfile, requestedVoice?: string): string | undefined {
  return textValue(requestedVoice) ?? textValue(profile.voice) ?? textValue(profile.extra?.voice);
}

function mcpConfig(profile: SpeechProfile, requestedVoice?: string): McpSpeechConfig {
  const extra = profile.extra;
  const command = textValue(extra?.command);
  if (!command) throw new SpeechGatewayError('请配置本地 MCP 语音启动命令');
  const voice = resolveMcpVoice(profile, requestedVoice);
  return {
    command,
    args: parseMcpArgs(extra?.args),
    toolName: textValue(extra?.toolName) || 'generate_voiceover',
    ...(voice ? { voice } : {}),
    processing: textValue(extra?.processing) || 'clarity',
    language: profile.language || textValue(extra?.language) || 'Chinese',
    seed: parseOptionalSeed(extra?.seed),
  };
}

async function speakWithMcp(text: string, config: McpSpeechConfig, signal?: AbortSignal) {
  const client = new McpSpeechClient(config);
  try {
    return await client.synthesize(text, signal);
  } finally {
    // 本次合成拥有子进程，失败或取消时也必须回收。
    client.dispose();
  }
}

export const mcpSpeechProvider: SpeechProvider = {
  driver: 'mcp_speech',
  supportsTimestamps: true,
  endpointOrigin: () => undefined,
  isConfigured: (profile) => Boolean(textValue(profile.extra?.command)),
  synthesize(req, { deps }) {
    const synthesizer = deps.mcpSynthesizer ?? speakWithMcp;
    return synthesizer(req.text, mcpConfig(req.profile, req.voice), req.signal);
  },
};
