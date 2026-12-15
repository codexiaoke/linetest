import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { z } from 'zod';
import {
  ASR_PROTOCOL_VERSION,
  RecognitionTranscriptSchema,
  SpeechRecognitionSummarySchema,
  TICKS_PER_SECOND,
  type AppConfig,
  type PluginStatusSummary,
  type PronunciationRule,
  type RecognitionTranscript,
  type SpeechRecognitionConfig,
  type SpeechRecognitionLanguage,
  type SpeechRecognitionTestState,
} from '@linetest/contracts';
import { extractAsrHotwords, groupWordsIntoSegments, parseAsrToolResult } from './asr-protocol.js';
import { parseArgsString } from '../../../infra/arg-parser.js';
import { McpSpeechClient } from '../tts/mcp-speech-client.js';
import {
  OPENAI_SPEECH_PLUGIN_ID,
  RecognitionHttpError,
  type PluginHost,
} from '../../plugins/index.js';
import { recognitionPrivacy } from './speech-recognition-config.js';
import type { prepareRecognitionWav } from '../../../infra/media/speech-recognition-wav.js';
import { withRecognitionWav, type TranscribeAudioInput } from './voice-wav.js';

type McpConfig = Extract<SpeechRecognitionConfig, { driver: 'mcp' }>;

interface TranscribeOptions {
  language?: SpeechRecognitionLanguage;
  pronunciationDict?: readonly PronunciationRule[] | undefined;
}
/** 生产识别使用实际转码时长和至少 300 秒的调用预算；测试可替换转码与最小预算。 */
export interface SpeechRecognitionDependencies {
  prepareWav?: typeof prepareRecognitionWav;
  minTimeoutMs?: number;
}

/** 宿主持有插件宿主和识别服务，保存配置及关闭应用时通知服务释放在途请求。 */
interface ServiceOptions {
  config: () => Pick<AppConfig, 'speechRecognition' | 'voiceCloudConsent'> & {
    ffmpegPath?: string | undefined;
  };
  pluginHost: Pick<
    PluginHost,
    'alignAudio' | 'speechEndpoint' | 'testSpeechConnection' | 'summaries' | 'redactSecrets'
  >;
  shutdown: AbortSignal;
  onStateChange?: () => void;
  dependencies?: SpeechRecognitionDependencies;
  localAsr?: {
    isConfigured: (modelId: string) => boolean;
    testConnection: (modelId: string, signal: AbortSignal) => Promise<string>;
    transcribe: (input: {
      wavPath: string;
      modelId: string;
      language: SpeechRecognitionLanguage;
      signal: AbortSignal;
    }) => Promise<RecognitionTranscript>;
  };
}
// 仅宿主生成的配置检查提示可展示。第三方错误即使做过凭据替换也不能进入 IPC、日志或快照。
class RecognitionSetupError extends Error {}
const localModelUnavailable = '请先安装本地识别模型并检查离线语音运行库';

function recognitionFailure(error: unknown, signal: AbortSignal) {
  if (signal.aborted && signal.reason?.name !== 'TimeoutError') return new Error('语音识别已取消');
  if (
    signal.reason?.name === 'TimeoutError' ||
    (error instanceof Error && error.name === 'TimeoutError')
  )
    return Object.assign(new Error('语音识别超时'), { name: 'TimeoutError' });
  if (error instanceof RecognitionSetupError) return error;
  if (error instanceof RecognitionHttpError) return new RecognitionHttpError(error.status);
  if (error instanceof Error && error.message.startsWith('无法启动本地 MCP'))
    return new Error('无法启动本地识别服务');
  if (error instanceof TypeError) return new Error('语音识别服务不可用');
  return new Error('语音识别服务返回错误');
}

const toolListSchema = z.object({
  tools: z.array(z.object({ name: z.string(), inputSchema: z.unknown().optional() })),
  nextCursor: z.string().optional(),
});
const toolInputSchema = z.object({ properties: z.record(z.string(), z.unknown()) });

/** 经 stdio 列举工具，不发送音频。首次查询的 120 秒预算同时覆盖握手期间的模型加载。 */
async function checkMcpTool(client: McpSpeechClient, toolName: string, signal: AbortSignal) {
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = toolListSchema.safeParse(await client.listTools(signal, 120_000, cursor));
    if (!page.success)
      throw new RecognitionSetupError('无法读取识别服务的信息，请检查安装和启动方式');
    const tool = page.data.tools.find((entry) => entry.name === toolName);
    if (tool) {
      const input = toolInputSchema.safeParse(tool.inputSchema);
      if (!input.success || !Object.hasOwn(input.data.properties, 'audio_path'))
        throw new RecognitionSetupError('这个服务无法接收录音，请检查安装和启动方式');
      return '连接成功';
    }
    cursor = page.data.nextCursor;
    if (cursor && seen.has(cursor))
      throw new RecognitionSetupError('识别服务返回的信息有误，请检查安装和启动方式');
    if (cursor) seen.add(cursor);
  } while (cursor);
  throw new RecognitionSetupError('未找到识别工具，请检查高级设置里的工具名');
}

/** 宿主统一识别入口。进程与当前配置绑定，取消、超时、换配置或退出均不会复用过期模型。 */
export class SpeechRecognitionService {
  private client: McpSpeechClient | undefined;
  private configLifetime = new AbortController();
  private testAbort: AbortController | undefined;
  private testState: SpeechRecognitionTestState = { status: 'idle' };

  constructor(private readonly options: ServiceOptions) {}

  private cloudPlugin(plugins = this.options.pluginHost.summaries()) {
    return plugins.find((plugin) => plugin.id === OPENAI_SPEECH_PLUGIN_ID);
  }

  private privacy(config: SpeechRecognitionConfig) {
    return recognitionPrivacy(config.driver === 'mcp' ? config.args : '', (text) =>
      this.options.pluginHost.redactSecrets(text),
    );
  }

  /** 快照只包含可公开的配置字段和已脱敏的测试结果。 */
  summary(plugins?: PluginStatusSummary[]) {
    const config = this.options.config().speechRecognition;
    const cloud = this.cloudPlugin(plugins);
    const openaiPluginConfigured = Boolean(cloud?.configured);
    // 选定本机识别后，即使启动命令尚未填好，也不能把语音指令交给曾经授权的云端服务。
    const endpoint =
      config.driver === 'openai_plugin' ? this.options.pluginHost.speechEndpoint() : undefined;
    const endpointId = endpoint && createHash('sha256').update(endpoint.href).digest('hex');
    const { redact, publicArgs, hasSecret } = this.privacy(config);
    return SpeechRecognitionSummarySchema.parse({
      driver: config.driver,
      openaiPluginConfigured,
      ...(endpoint &&
        endpointId && {
          voiceCloud: {
            origin: endpoint.origin,
            endpointId,
            allowed: this.options.config().voiceCloudConsent === endpointId,
          },
        }),
      testState: this.testState,
      configured:
        config.driver === 'mcp'
          ? Boolean(config.command.trim())
          : config.driver === 'local_model'
            ? Boolean(config.modelId.trim() && this.options.localAsr?.isConfigured(config.modelId))
            : Boolean(cloud?.enabled && openaiPluginConfigured),
      ...(config.driver === 'local_model' && {
        localModelId: redact(config.modelId),
        language: config.language,
      }),
      ...(config.driver === 'mcp' && {
        command: redact(config.command.trim()),
        args: publicArgs,
        hasSecret,
        language: config.language,
        toolName: redact(config.toolName),
      }),
    });
  }

  private getClient(config: McpConfig) {
    if (!config.command.trim()) throw new RecognitionSetupError('请先在高级设置里填写启动命令');
    return (this.client ??= new McpSpeechClient({
      command: config.command.trim(),
      args: parseArgsString(config.args),
      toolName: config.toolName,
      purpose: 'recognition',
    }));
  }

  /** 配置变更先中止旧代的转码、查询和识别，再允许新配置创建客户端。 */
  onConfigChanged() {
    this.dispose();
    this.configLifetime = new AbortController();
  }

  /** 宿主关闭后，排队和转码中的调用均不能重新启动模型。 */
  dispose() {
    this.configLifetime.abort();
    this.testAbort?.abort();
    this.testAbort = undefined;
    this.testState = { status: 'idle' };
    this.client?.dispose();
    this.client = undefined;
  }

  /** 仅检查已保存配置。旧请求不能覆盖新配置或较新测试的快照。 */
  async testConnection() {
    this.testAbort?.abort();
    const controller = new AbortController();
    this.testAbort = controller;
    const signal = AbortSignal.any([
      controller.signal,
      this.options.shutdown,
      this.configLifetime.signal,
    ]);
    const config = this.options.config().speechRecognition;
    const { redact } = this.privacy(config);
    this.testState = { status: 'testing' };
    this.options.onStateChange?.();
    let result: { ok: boolean; message: string };
    try {
      signal.throwIfAborted();
      if (config.driver !== 'openai_plugin') {
        const message =
          config.driver === 'local_model'
            ? await this.requireLocalAsr(config.modelId).testConnection(config.modelId, signal)
            : await checkMcpTool(this.getClient(config), config.toolName, signal);
        result = { ok: true, message: redact(message) };
      } else {
        result = await this.options.pluginHost.testSpeechConnection(signal);
      }
    } catch (error) {
      const message =
        error instanceof RecognitionSetupError
          ? redact(error.message)
          : recognitionFailure(error, signal).message;
      result = { ok: false, message };
    }
    if (this.testAbort === controller && !signal.aborted) {
      this.testAbort = undefined;
      this.testState = {
        status: result.ok ? 'ok' : 'error',
        message: result.message,
        checkedAt: new Date().toISOString(),
      };
      this.options.onStateChange?.();
    }
    return result;
  }

  private async transcribeWithCloud(
    audio: TranscribeAudioInput,
    active: AbortSignal,
  ): Promise<RecognitionTranscript> {
    const media =
      audio.kind === 'voice'
        ? { filename: 'voice.wav', bytes: audio.bytes }
        : audio.kind === 'bytes'
          ? audio
          : {
              filename: basename(audio.filePath),
              bytes: await readFile(audio.filePath, { signal: active }),
            };
    const words = await this.options.pluginHost.alignAudio(
      { kind: 'audio', filename: media.filename, bytes: media.bytes },
      active,
    );
    active.throwIfAborted();
    // 插件已按时间顺序返回合法词表；不重复校时，也不为未上报的引擎猜测模型名。
    const segments = groupWordsIntoSegments(words);
    return RecognitionTranscriptSchema.parse({ protocol: ASR_PROTOCOL_VERSION, segments });
  }

  private requireLocalAsr(id: string) {
    const local = this.options.localAsr;
    if (!id.trim() || !local?.isConfigured(id))
      throw new RecognitionSetupError(localModelUnavailable);
    return local;
  }

  private async transcribeLocally(
    config: Exclude<SpeechRecognitionConfig, { driver: 'openai_plugin' }>,
    audio: TranscribeAudioInput,
    context: {
      options: TranscribeOptions;
      active: AbortSignal;
      redact: (text: string) => string;
      ffmpegPath?: string | undefined;
    },
  ): Promise<RecognitionTranscript> {
    const { options, active, redact, ffmpegPath } = context;
    const language = options.language ?? config.language;
    const wav = { active, ffmpegPath, prepare: this.options.dependencies?.prepareWav };
    if (config.driver === 'local_model') {
      const local = this.requireLocalAsr(config.modelId);
      return withRecognitionWav(audio, wav, async (wavPath) => {
        const transcript = await local.transcribe({
          wavPath,
          modelId: config.modelId,
          language,
          signal: active,
        });
        active.throwIfAborted();
        return RecognitionTranscriptSchema.parse(transcript);
      });
    }
    const client = this.getClient(config);
    const recognizeWav = async (wavPath: string, durationTicks: number) => {
      const timeoutMs = Math.max(
        this.options.dependencies?.minTimeoutMs ?? 300_000,
        Math.ceil((durationTicks * 2000) / TICKS_PER_SECOND),
      );
      const hotwords = extractAsrHotwords(options.pronunciationDict);
      const result = await client.callToolRaw(
        config.toolName,
        {
          audio_path: wavPath,
          language,
          want_words: true,
          ...(hotwords.length && { hotwords }),
        },
        active,
        timeoutMs,
      );
      active.throwIfAborted();
      return parseAsrToolResult(result, { maxDurationTicks: durationTicks, redact });
    };
    return withRecognitionWav(audio, wav, recognizeWav);
  }

  /** 按当前驱动转写，返回以音频开头为零点的整数 ticks；无作品时省略热词。 */
  async transcribe(
    audio: TranscribeAudioInput,
    options: TranscribeOptions = {},
    signal?: AbortSignal,
  ): Promise<RecognitionTranscript> {
    const { speechRecognition: config, ffmpegPath } = this.options.config();
    const signals = [this.options.shutdown, this.configLifetime.signal];
    if (signal) signals.push(signal);
    const active = AbortSignal.any(signals);
    const { redact } = this.privacy(config);
    try {
      active.throwIfAborted();
      if (audio.kind === 'voice' && audio.local !== (config.driver !== 'openai_plugin'))
        throw new Error('识别服务已更换，请重新录音');
      if (config.driver === 'openai_plugin') {
        return await this.transcribeWithCloud(audio, active);
      }
      return await this.transcribeLocally(config, audio, { options, active, redact, ffmpegPath });
    } catch (error) {
      throw recognitionFailure(error, active);
    }
  }
}
