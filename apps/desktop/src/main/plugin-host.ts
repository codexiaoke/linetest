import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path';
import { z } from 'zod';
import {
  TICKS_PER_SECOND,
  type AppConfig,
  type AssetRecord,
  type NarrationWord,
  type PluginStatusSummary,
} from '@linetest/contracts';
import {
  PluginRegistry,
  type AgentToolDefinition,
  type MediaSearchItem,
  type MediaSourcePlugin,
  type SpeechPlugin,
} from '@linetest/plugin-sdk';
import { mediaMime } from './asset-ingest.js';
import { McpSpeechClient, parseArgsString, type McpSpeechConfig } from './mcp-speech-client.js';
import type { TtsSynthesizer } from './tts-service.js';

export const MCP_SPEECH_PLUGIN_ID = 'mcp_speech';
export const OPENAI_SPEECH_PLUGIN_ID = 'openai_speech';
export const LOCAL_MEDIA_LIBRARY_PLUGIN_ID = 'local_media_library';

type StoredPlugins = AppConfig['plugins'];
type FetchImpl = typeof fetch;

function stringSetting(settings: Record<string, unknown> | undefined, key: string, fallback = '') {
  const value = settings?.[key];
  return typeof value === 'string' ? value.trim() : fallback;
}

/** 根据 OpenAI 兼容语音接口构建 SpeechPlugin，支持 TTS 合成与 Whisper 词级对齐。 */
function createOpenAiSpeechPlugin(
  rawSettings: Record<string, unknown> | undefined,
  fetchImpl: FetchImpl,
): SpeechPlugin {
  const baseUrl = (stringSetting(rawSettings, 'baseUrl') || 'https://api.openai.com/v1').replace(
    /\/+$/,
    '',
  );
  const apiKey = stringSetting(rawSettings, 'apiKey');
  const ttsModel = stringSetting(rawSettings, 'ttsModel') || 'gpt-4o-mini-tts';
  const voice = stringSetting(rawSettings, 'voice') || 'alloy';
  const asrModel = stringSetting(rawSettings, 'asrModel') || 'whisper-1';

  return {
    id: OPENAI_SPEECH_PLUGIN_ID,
    kind: 'speech',
    tools: [],
    async synthesize(text, signal) {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (apiKey) headers.authorization = 'Bearer ' + apiKey;
      const response = await fetchImpl(baseUrl + '/audio/speech', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: ttsModel,
          voice,
          input: text,
          response_format: 'wav',
        }),
        signal,
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(`语音插件合成失败 (${response.status})：${detail.slice(0, 200)}`);
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      return {
        audio: { filename: 'speech.wav', kind: 'audio', bytes },
        words: [],
      };
    },
    async align(audio, signal) {
      const form = new FormData();
      const copy = new Uint8Array(audio.bytes.byteLength);
      copy.set(audio.bytes);
      form.append('file', new Blob([copy.buffer], { type: 'audio/wav' }), audio.filename);
      form.append('model', asrModel);
      form.append('response_format', 'verbose_json');
      form.append('timestamp_granularities[]', 'word');
      const headers: Record<string, string> = {};
      if (apiKey) headers.authorization = 'Bearer ' + apiKey;
      const response = await fetchImpl(baseUrl + '/audio/transcriptions', {
        method: 'POST',
        headers,
        body: form,
        signal,
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(`语音对齐失败 (${response.status})：${detail.slice(0, 200)}`);
      }
      const payload = z
        .object({
          words: z
            .array(
              z.object({
                word: z.string(),
                start: z.number().nonnegative(),
                end: z.number().nonnegative(),
              }),
            )
            .default([]),
        })
        .parse(await response.json());
      let cursor = 0;
      return payload.words.flatMap((item, index): NarrationWord[] => {
        const text = item.word.trim();
        if (!text) return [];
        const startTick = Math.max(cursor, Math.round(item.start * TICKS_PER_SECOND));
        const endTick = Math.max(startTick + 1, Math.round(item.end * TICKS_PER_SECOND));
        cursor = endTick;
        return [{ id: 'asr-' + index, text, startTick, endTick }];
      });
    },
  };
}

function scanLocalMedia(root: string, query: string, maxFiles = 120): MediaSearchItem[] {
  const resolvedRoot = realpathSync.native(root);
  const needle = query.trim().toLowerCase();
  const matches: MediaSearchItem[] = [];
  function walk(dir: string, depth: number) {
    if (depth > 3 || matches.length >= maxFiles) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (matches.length >= maxFiles) return;
      if (entry.name.startsWith('.')) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const mime = mediaMime(full);
      if (!mime) continue;
      const mediaKind = mime.split('/')[0];
      if (mediaKind !== 'image' && mediaKind !== 'video' && mediaKind !== 'audio') continue;
      const rel = relative(resolvedRoot, full).split(sep).join('/');
      if (needle && !rel.toLowerCase().includes(needle)) continue;
      matches.push({
        id: rel,
        title: basename(full),
        kind: mediaKind as AssetRecord['kind'],
      });
    }
  }
  walk(resolvedRoot, 0);
  return matches;
}

/** 本机自定义素材库检索插件：仅在创作者配置的根目录内只读检索并向 ACP 暴露检索工具。 */
function createLocalMediaLibraryPlugin(
  rawSettings: Record<string, unknown> | undefined,
): MediaSourcePlugin {
  const libraryDir = stringSetting(rawSettings, 'libraryDir');
  const searchInput = z.strictObject({
    query: z.string().default(''),
    limit: z.number().int().min(1).max(50).default(20),
  });
  const searchOutput = z.strictObject({
    libraryDir: z.string(),
    items: z.array(
      z.strictObject({
        id: z.string(),
        title: z.string(),
        kind: z.enum(['video', 'image', 'audio', 'font', 'image_sequence', 'model_3d']),
      }),
    ),
  });
  const plugin: MediaSourcePlugin = {
    id: LOCAL_MEDIA_LIBRARY_PLUGIN_ID,
    kind: 'media_source',
    tools: [
      {
        name: 'search_media_library',
        description:
          '检索创作者在设置页配置的本地素材库目录，返回匹配的图片、视频或音频相对路径列表。',
        inputSchema: searchInput,
        outputSchema: searchOutput,
        async execute(input, signal) {
          signal.throwIfAborted();
          if (!libraryDir) throw new Error('尚未在设置页配置本地素材库目录');
          const { query, limit } = searchInput.parse(input);
          const items = (await plugin.search(query, signal)).slice(0, limit);
          return {
            libraryDir,
            items: items.map(({ id, title, kind }) => ({ id, title, kind })),
          };
        },
      },
    ],
    async search(query, signal) {
      signal.throwIfAborted();
      if (!libraryDir) return [];
      const stat = statSync(libraryDir, { throwIfNoEntry: false });
      if (!stat?.isDirectory()) return [];
      return scanLocalMedia(libraryDir, query);
    },
    async fetch(id, signal) {
      signal.throwIfAborted();
      if (!libraryDir) throw new Error('尚未配置本地素材库目录');
      const root = realpathSync.native(libraryDir);
      const target = realpathSync.native(join(root, id));
      const rel = relative(root, target);
      if (!rel || rel.startsWith('..') || isAbsolute(rel))
        throw new Error('素材路径超出本地素材库目录');
      const mime = mediaMime(target);
      const kind = mime?.split('/')[0];
      if (kind !== 'image' && kind !== 'video' && kind !== 'audio')
        throw new Error('不支持的素材扩展名：' + extname(target));
      return {
        filename: basename(target),
        kind,
        bytes: new Uint8Array(readFileSync(target)),
      };
    },
  };
  return plugin;
}

function parseSeed(raw: string): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : undefined;
}

function resolveMcpSpeechConfig(
  rawSettings: Record<string, unknown> | undefined,
): McpSpeechConfig | undefined {
  const command = stringSetting(rawSettings, 'command');
  if (!command) return undefined;
  const args = parseArgsString(stringSetting(rawSettings, 'args'));
  const toolName = stringSetting(rawSettings, 'toolName') || 'generate_voiceover';
  const processing = stringSetting(rawSettings, 'processing') || 'clarity';
  const language = stringSetting(rawSettings, 'language') || 'Chinese';
  const seed = parseSeed(stringSetting(rawSettings, 'seed'));
  return { command, args, toolName, processing, language, seed };
}

/** 通过本地 stdio MCP 服务执行语音合成（如本机 Qwen3-TTS / 克隆音色 MCP）。 */
function createMcpSpeechPlugin(client: McpSpeechClient): SpeechPlugin {
  return {
    id: MCP_SPEECH_PLUGIN_ID,
    kind: 'speech',
    tools: [],
    async synthesize(text, signal) {
      const result = await client.synthesize(text, signal);
      return {
        audio: { filename: 'speech.wav', kind: 'audio', bytes: result.wav },
        words: result.words,
      };
    },
    align() {
      return Promise.resolve([]);
    },
  };
}

/**
 * 主进程插件宿主：
 * 统一从本机 `~/.linetest/config.json` 加载并刷新内置/可配插件实例，
 * 向快照只暴露脱敏后的安全摘要，向配音服务与 ACP 工具桥提供已启用插件能力。
 */
export class PluginHost {
  private registry = new PluginRegistry();
  private mcpClient: McpSpeechClient | undefined;
  private mcpConfigKey = '';
  private mcpSpeechPlugin: SpeechPlugin | undefined;
  private speechPlugin: SpeechPlugin | undefined;
  private mediaPlugin: MediaSourcePlugin | undefined;
  private stored: StoredPlugins = {};
  private readonly fetchImpl: FetchImpl;

  constructor(plugins: StoredPlugins = {}, fetchImpl: FetchImpl = globalThis.fetch) {
    this.fetchImpl = fetchImpl;
    this.reload(plugins);
  }

  reload(plugins: StoredPlugins) {
    this.stored = plugins;
    const next = new PluginRegistry();

    const mcpCfg = plugins[MCP_SPEECH_PLUGIN_ID];
    const resolvedMcp = resolveMcpSpeechConfig(mcpCfg?.settings);
    const nextMcpKey = resolvedMcp ? JSON.stringify(resolvedMcp) : '';
    const mcpActive = Boolean(mcpCfg?.enabled && resolvedMcp);
    if (!mcpActive || nextMcpKey !== this.mcpConfigKey) {
      this.mcpClient?.dispose();
      this.mcpClient = undefined;
      this.mcpConfigKey = '';
    }
    if (mcpActive && resolvedMcp) {
      if (!this.mcpClient) {
        this.mcpClient = new McpSpeechClient(resolvedMcp);
        this.mcpConfigKey = nextMcpKey;
      }
      const mcpPlugin = createMcpSpeechPlugin(this.mcpClient);
      next.register(mcpPlugin, true);
      this.mcpSpeechPlugin = mcpPlugin;
    } else {
      this.mcpSpeechPlugin = undefined;
    }

    const speechCfg = plugins[OPENAI_SPEECH_PLUGIN_ID];
    const speech = createOpenAiSpeechPlugin(speechCfg?.settings, this.fetchImpl);
    next.register(speech, Boolean(speechCfg?.enabled));
    this.speechPlugin = speechCfg?.enabled ? speech : undefined;

    const mediaCfg = plugins[LOCAL_MEDIA_LIBRARY_PLUGIN_ID];
    const media = createLocalMediaLibraryPlugin(mediaCfg?.settings);
    const hasDir = Boolean(stringSetting(mediaCfg?.settings, 'libraryDir'));
    next.register(media, Boolean(mediaCfg?.enabled && hasDir));
    this.mediaPlugin = mediaCfg?.enabled && hasDir ? media : undefined;

    this.registry = next;
  }

  /** 关闭并清理长驻插件子进程（例如本地 MCP 语音服务）。 */
  dispose() {
    this.mcpClient?.dispose();
    this.mcpClient = undefined;
    this.mcpConfigKey = '';
    this.mcpSpeechPlugin = undefined;
  }

  /** 将设置页传入的非空配置与原有持久化配置合并；密钥留空时保留已保存密钥。 */
  mergeSettings(
    pluginId: string,
    enabled: boolean,
    incoming: Record<string, string>,
  ): StoredPlugins {
    if (
      pluginId !== MCP_SPEECH_PLUGIN_ID &&
      pluginId !== OPENAI_SPEECH_PLUGIN_ID &&
      pluginId !== LOCAL_MEDIA_LIBRARY_PLUGIN_ID
    )
      throw new Error('未知插件标识：' + pluginId);
    const prev = this.stored[pluginId]?.settings ?? {};
    const merged: Record<string, string> = {};
    for (const [k, v] of Object.entries(prev)) {
      if (typeof v === 'string') merged[k] = v;
    }
    for (const [k, raw] of Object.entries(incoming)) {
      const value = raw.trim();
      if (k === 'apiKey') {
        // 密钥字段留空表示保持原有密钥；如需清除可传入显式占位或禁用插件。
        if (value) merged[k] = value;
      } else if (value) {
        merged[k] = value;
      } else {
        delete merged[k];
      }
    }
    return {
      ...this.stored,
      [pluginId]: { enabled, settings: merged },
    };
  }

  /** 返回当前已启用的插件工具列表，自动挂载到 ACP 内置 stdio 工具桥。 */
  listAgentTools(): readonly AgentToolDefinition[] {
    return this.registry.listAgentTools();
  }

  /** 返回当前活跃语音插件的缓存隔离键，避免切换配音引擎时误命中旧引擎缓存。 */
  activeSpeechCacheKey(): string | undefined {
    if (this.mcpSpeechPlugin && this.mcpConfigKey) {
      return MCP_SPEECH_PLUGIN_ID + ':' + this.mcpConfigKey;
    }
    if (this.speechPlugin) {
      const settings = this.stored[OPENAI_SPEECH_PLUGIN_ID]?.settings;
      const baseUrl = stringSetting(settings, 'baseUrl');
      const hasKey = Boolean(stringSetting(settings, 'apiKey'));
      if (hasKey || baseUrl) {
        const ttsModel = stringSetting(settings, 'ttsModel') || 'gpt-4o-mini-tts';
        const voice = stringSetting(settings, 'voice') || 'alloy';
        return `${OPENAI_SPEECH_PLUGIN_ID}:${baseUrl}:${ttsModel}:${voice}`;
      }
    }
    return undefined;
  }

  /** 若已启用并配置语音插件，返回可直接接入 tts-service 的合成器函数；否则回退系统配音。 */
  activeSpeechSynthesizer(signal?: AbortSignal): TtsSynthesizer | undefined {
    const mcpPlugin = this.mcpSpeechPlugin;
    if (mcpPlugin) {
      return async (text) => {
        const controller = new AbortController();
        const activeSignal = signal
          ? AbortSignal.any([signal, controller.signal])
          : controller.signal;
        const result = await mcpPlugin.synthesize(text, activeSignal);
        return result.audio.bytes;
      };
    }
    const plugin = this.speechPlugin;
    if (!plugin) return undefined;
    const settings = this.stored[OPENAI_SPEECH_PLUGIN_ID]?.settings;
    const hasKey = Boolean(stringSetting(settings, 'apiKey'));
    const customBase = Boolean(stringSetting(settings, 'baseUrl'));
    if (!hasKey && !customBase) return undefined;
    return async (text) => {
      const controller = new AbortController();
      const activeSignal = signal
        ? AbortSignal.any([signal, controller.signal])
        : controller.signal;
      const result = await plugin.synthesize(text, activeSignal);
      return result.audio.bytes;
    };
  }

  activeSpeechPlugin(): SpeechPlugin | undefined {
    return this.mcpSpeechPlugin ?? this.speechPlugin;
  }

  activeMediaSource(): MediaSourcePlugin | undefined {
    return this.mediaPlugin;
  }

  /** 生成可安全下发给渲染进程的插件状态摘要，严禁包含任何 apiKey 明文。 */
  summaries(): PluginStatusSummary[] {
    const mcpCfg = this.stored[MCP_SPEECH_PLUGIN_ID];
    const mcpSettings = mcpCfg?.settings;
    const mcpCommand = stringSetting(mcpSettings, 'command');
    const mcpArgs = stringSetting(mcpSettings, 'args');
    const mcpToolName = stringSetting(mcpSettings, 'toolName');
    const mcpProcessing = stringSetting(mcpSettings, 'processing');
    const mcpLanguage = stringSetting(mcpSettings, 'language');
    const mcpSeed = stringSetting(mcpSettings, 'seed');

    const speechCfg = this.stored[OPENAI_SPEECH_PLUGIN_ID];
    const speechSettings = speechCfg?.settings;
    const hasApiKey = Boolean(stringSetting(speechSettings, 'apiKey'));
    const baseUrl = stringSetting(speechSettings, 'baseUrl');
    const ttsModel = stringSetting(speechSettings, 'ttsModel');
    const voice = stringSetting(speechSettings, 'voice');
    const asrModel = stringSetting(speechSettings, 'asrModel');

    const mediaCfg = this.stored[LOCAL_MEDIA_LIBRARY_PLUGIN_ID];
    const libraryDir = stringSetting(mediaCfg?.settings, 'libraryDir');

    return [
      {
        id: MCP_SPEECH_PLUGIN_ID,
        name: '本地 MCP 语音合成（stdio）',
        kind: 'speech',
        description:
          '直连本机 stdio MCP 配音服务（如 Qwen3-TTS / 本人克隆音色），长驻复用已加载模型并优先用于一键生成配音。',
        enabled: Boolean(mcpCfg?.enabled),
        configured: Boolean(mcpCommand),
        publicSettings: {
          ...(mcpCommand ? { command: mcpCommand } : {}),
          ...(mcpArgs ? { args: mcpArgs } : {}),
          ...(mcpToolName ? { toolName: mcpToolName } : {}),
          ...(mcpProcessing ? { processing: mcpProcessing } : {}),
          ...(mcpLanguage ? { language: mcpLanguage } : {}),
          ...(mcpSeed ? { seed: mcpSeed } : {}),
        },
        hasSecret: false,
        tools: [],
      },
      {
        id: OPENAI_SPEECH_PLUGIN_ID,
        name: 'OpenAI 兼容语音（TTS / ASR）',
        kind: 'speech',
        description:
          '接入 OpenAI 或任意兼容服务（如本地 Kokoro / Whisper）生成高品质旁白音频与词级时间戳。',
        enabled: Boolean(speechCfg?.enabled),
        configured: hasApiKey || Boolean(baseUrl),
        publicSettings: {
          ...(baseUrl ? { baseUrl } : {}),
          ...(ttsModel ? { ttsModel } : {}),
          ...(voice ? { voice } : {}),
          ...(asrModel ? { asrModel } : {}),
        },
        hasSecret: hasApiKey,
        tools: [],
      },
      {
        id: LOCAL_MEDIA_LIBRARY_PLUGIN_ID,
        name: '本地素材库检索',
        kind: 'media_source',
        description:
          '指定本机常用素材文件夹，自动向右侧 ACP 智能体挂载 `search_media_library` 只读检索工具。',
        enabled: Boolean(mediaCfg?.enabled),
        configured: Boolean(libraryDir),
        publicSettings: libraryDir ? { libraryDir } : {},
        hasSecret: false,
        tools: mediaCfg?.enabled && libraryDir ? ['search_media_library'] : [],
      },
    ];
  }
}
