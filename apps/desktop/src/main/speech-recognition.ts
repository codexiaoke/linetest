import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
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
import { McpSpeechClient, parseArgsString } from './mcp-speech-client.js';
import { OPENAI_SPEECH_PLUGIN_ID, RecognitionHttpError, type PluginHost } from './plugin-host.js';
import { recognitionPrivacy } from './speech-recognition-config.js';
import { prepareRecognitionWav, type RecognitionAudioInput } from './speech-recognition-wav.js';
import { withVoiceWav } from './voice-input.js';

type McpConfig = Extract<SpeechRecognitionConfig, { driver: 'mcp' }>;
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
  pluginHost: Pick<PluginHost, 'alignAudio' | 'speechEndpoint' | 'summaries' | 'redactSecrets'>;
  shutdown: AbortSignal;
  onStateChange?: () => void;
  dependencies?: SpeechRecognitionDependencies;
}
// 仅宿主生成的配置检查提示可展示。第三方错误即使做过凭据替换也不能进入 IPC、日志或快照。
class RecognitionSetupError extends Error {}

function recognitionFailure(error: unknown, signal: AbortSignal) {
  if (signal.aborted && signal.reason?.name !== 'TimeoutError') return new Error('语音识别已取消');
  if (
    signal.reason?.name === 'TimeoutError' ||
    (error instanceof Error && error.name === 'TimeoutError')
  )
    return Object.assign(new Error('语音识别超时'), { name: 'TimeoutError' });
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
    if (!page.success) throw new RecognitionSetupError('服务返回的 tools/list 格式无效');
    const tool = page.data.tools.find((entry) => entry.name === toolName);
    if (tool) {
      const input = toolInputSchema.safeParse(tool.inputSchema);
      if (!input.success || !Object.hasOwn(input.data.properties, 'audio_path'))
        throw new RecognitionSetupError(
          '识别工具「' + toolName + '」的 inputSchema 缺少必需属性 audio_path',
        );
      return '连接成功，已检测到识别工具「' + toolName + '」';
    }
    cursor = page.data.nextCursor;
    if (cursor && seen.has(cursor)) throw new RecognitionSetupError('服务返回了重复的工具列表游标');
    if (cursor) seen.add(cursor);
  } while (cursor);
  throw new RecognitionSetupError('未找到名为「' + toolName + '」的识别工具');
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
    const endpoint = this.options.pluginHost.speechEndpoint();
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
          : Boolean(cloud?.enabled && openaiPluginConfigured),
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
    if (!config.command.trim()) throw new RecognitionSetupError('请先填写本地 MCP 服务的启动命令');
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
      if (config.driver === 'mcp') {
        const message = await checkMcpTool(this.getClient(config), config.toolName, signal);
        result = { ok: true, message: redact(message) };
      } else {
        const plugin = this.cloudPlugin();
        if (!plugin?.enabled)
          throw new RecognitionSetupError('请先在「扩展能力」启用 OpenAI 兼容语音对齐插件');
        if (!plugin.configured)
          throw new RecognitionSetupError('请先在「扩展能力」填写 API 密钥或服务地址');
        result = { ok: true, message: '云端插件已启用并配置，本次仅检查本机配置。' };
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

  /** 按当前驱动转写，返回以音频开头为零点的整数 ticks；无作品时省略热词。 */
  async transcribe(
    audio:
      | RecognitionAudioInput
      | {
          kind: 'voice';
          configDir: string;
          bytes: Uint8Array;
          durationTicks: number;
          local: boolean;
        },
    options: {
      language?: SpeechRecognitionLanguage;
      pronunciationDict?: readonly PronunciationRule[] | undefined;
    } = {},
    signal?: AbortSignal,
  ): Promise<RecognitionTranscript> {
    const { speechRecognition: config, ffmpegPath } = this.options.config();
    const signals = [this.options.shutdown, this.configLifetime.signal];
    if (signal) signals.push(signal);
    const active = AbortSignal.any(signals);
    const { redact } = this.privacy(config);
    try {
      active.throwIfAborted();
      if (audio.kind === 'voice' && audio.local && config.driver !== 'mcp')
        throw new Error('本地识别服务已更换，请重新录音');
      if (config.driver === 'openai_plugin' || (audio.kind === 'voice' && !audio.local)) {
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
        const segments = groupWordsIntoSegments(
          words.map(({ text, startTick, endTick }) => ({
            text,
            startTick,
            endTick,
          })),
        );
        return RecognitionTranscriptSchema.parse({ protocol: ASR_PROTOCOL_VERSION, segments });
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
            language: options.language ?? config.language,
            want_words: true,
            ...(hotwords.length && { hotwords }),
          },
          active,
          timeoutMs,
        );
        active.throwIfAborted();
        return parseAsrToolResult(result, { maxDurationTicks: durationTicks, redact });
      };
      if (audio.kind === 'voice')
        return await withVoiceWav(audio.configDir, audio.bytes, active, (path) =>
          recognizeWav(path, audio.durationTicks),
        );
      const tempDir = await mkdtemp(join(tmpdir(), 'linetest-asr-'));
      try {
        const wavPath = join(tempDir, 'audio-16k.wav');
        const prepare = this.options.dependencies?.prepareWav ?? prepareRecognitionWav;
        const { durationTicks } = await prepare(audio, wavPath, active, ffmpegPath);
        active.throwIfAborted();
        return await recognizeWav(wavPath, durationTicks);
      } finally {
        // Windows 上被取消的子进程可能稍后才释放 WAV 句柄；清理失败时保留原识别结果或异常。
        await rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
          () => console.warn('语音识别临时目录清理失败'),
        );
      }
    } catch (error) {
      throw recognitionFailure(error, active);
    }
  }
}
