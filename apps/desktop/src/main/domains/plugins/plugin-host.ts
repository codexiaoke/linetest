import type { PluginStatusSummary } from '@linetest/contracts';
import {
  PluginRegistry,
  type AgentToolDefinition,
  type GenerativeMediaPlugin,
  type MediaSourcePlugin,
  type PluginManifest,
  type PluginMedia,
  type SpeechPlugin,
} from '@linetest/plugin-sdk';
import { summarizeCosmicScifiPack } from './builtin/cosmic-scifi.js';
import { createLocalMediaLibraryPlugin, summarizeLocalMedia } from './builtin/local-media.js';
import { BUILTIN_PLUGIN_MANIFESTS, builtinPluginManifest } from './builtin/manifests.js';
import { createImagePlugin, imageSettings, summarizeOpenAiImage } from './builtin/openai-image.js';
import {
  createOpenAiSpeechPlugin,
  RecognitionHttpError,
  speechBaseUrl,
  speechOrigin,
  summarizeOpenAiSpeech,
  TRANSCRIPTIONS_PATH,
} from './builtin/openai-speech.js';
import {
  createPexelsPlugin,
  PEXELS_BASE_URL,
  summarizePexelsMedia,
} from './builtin/pexels-media.js';
import { createWikimediaPlugin, summarizeWikimediaMedia } from './builtin/wikimedia-media.js';
import { onlineMediaSettings, publicBaseUrl } from './http-media.js';
import {
  COSMIC_SCIFI_PACK_PLUGIN_ID,
  LOCAL_MEDIA_LIBRARY_PLUGIN_ID,
  MCP_SPEECH_PLUGIN_ID,
  OPENAI_IMAGE_GEN_PLUGIN_ID,
  OPENAI_SPEECH_PLUGIN_ID,
  PEXELS_MEDIA_PLUGIN_ID,
  WIKIMEDIA_MEDIA_PLUGIN_ID,
  stringSetting,
  type FetchImpl,
  type PluginSettings,
  type StoredPlugins,
} from './plugin-ids.js';
import { createSecretRedactor } from './secret-redaction.js';

export {
  COSMIC_SCIFI_PACK_PLUGIN_ID,
  LOCAL_MEDIA_LIBRARY_PLUGIN_ID,
  MCP_SPEECH_PLUGIN_ID,
  OPENAI_IMAGE_GEN_PLUGIN_ID,
  OPENAI_SPEECH_PLUGIN_ID,
  PEXELS_MEDIA_PLUGIN_ID,
  WIKIMEDIA_MEDIA_PLUGIN_ID,
  RecognitionHttpError,
};

const CONFIGURABLE_PLUGINS = new Set<string>([
  OPENAI_SPEECH_PLUGIN_ID,
  LOCAL_MEDIA_LIBRARY_PLUGIN_ID,
  OPENAI_IMAGE_GEN_PLUGIN_ID,
  PEXELS_MEDIA_PLUGIN_ID,
  WIKIMEDIA_MEDIA_PLUGIN_ID,
]);

function assertConfigurablePlugin(pluginId: string): void {
  if (pluginId === COSMIC_SCIFI_PACK_PLUGIN_ID) throw new Error('内置原语包配置为只读');
  if (pluginId === MCP_SPEECH_PLUGIN_ID) {
    throw new Error('本地 MCP 语音已统一至「设置 → 配音」配置档管理，请前往配音设置修改');
  }
  if (!CONFIGURABLE_PLUGINS.has(pluginId)) throw new Error('未知插件标识：' + pluginId);
}

function mergePluginFields(
  prev: PluginSettings,
  incoming: Record<string, string>,
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [k, v] of Object.entries(prev)) {
    if (typeof v === 'string') merged[k] = v;
  }
  for (const [k, raw] of Object.entries(incoming)) {
    const value = raw.trim();
    if (value) merged[k] = value;
    else if (k !== 'apiKey') delete merged[k];
  }
  return merged;
}

/**
 * 主进程插件宿主：
 * 统一从本机 `~/.linetest/config.json` 加载并刷新内置/可配插件实例，
 * 向快照只暴露脱敏后的安全摘要，向词级对齐与 ACP 工具桥提供已启用插件能力。
 * 配音合成统一由 `speechProfiles` 与语音网关负责，插件层不再注册独立 MCP 配音入口。
 */
export class PluginHost {
  private registry = new PluginRegistry();
  private speechPlugin: SpeechPlugin | undefined;
  private mediaPlugin: MediaSourcePlugin | undefined;
  private pexelsPlugin: MediaSourcePlugin | undefined;
  private wikimediaPlugin: MediaSourcePlugin | undefined;
  private imagePlugin: GenerativeMediaPlugin | undefined;
  private stored: StoredPlugins = {};
  private redact = (text: string) => text;
  private readonly fetchImpl: FetchImpl;

  constructor(plugins: StoredPlugins = {}, fetchImpl: FetchImpl = globalThis.fetch) {
    this.fetchImpl = fetchImpl;
    this.reload(plugins);
  }

  reload(plugins: StoredPlugins) {
    this.stored = plugins;
    this.redact = createSecretRedactor(plugins);
    const next = new PluginRegistry();
    this.speechPlugin = this.registerSpeechPlugin(next, plugins[OPENAI_SPEECH_PLUGIN_ID]);
    this.mediaPlugin = this.registerLocalMediaPlugin(next, plugins[LOCAL_MEDIA_LIBRARY_PLUGIN_ID]);
    this.imagePlugin = this.registerImagePlugin(next, plugins[OPENAI_IMAGE_GEN_PLUGIN_ID]);
    this.pexelsPlugin = this.registerPexelsPlugin(next, plugins[PEXELS_MEDIA_PLUGIN_ID]);
    // 免密钥图库只在未设置时默认启用，不能在重载时覆盖用户的关闭选择。
    const enabled = plugins[WIKIMEDIA_MEDIA_PLUGIN_ID]?.enabled ?? true;
    const wikimedia = createWikimediaPlugin(this.fetchImpl);
    next.register(wikimedia, enabled, builtinPluginManifest(WIKIMEDIA_MEDIA_PLUGIN_ID));
    this.wikimediaPlugin = enabled ? wikimedia : undefined;
    this.disableAgentTools();
    this.registry = next;
  }

  private registerSpeechPlugin(next: PluginRegistry, cfg: StoredPlugins[string] | undefined) {
    const plugin = createOpenAiSpeechPlugin(cfg?.settings, this.fetchImpl);
    next.register(plugin, Boolean(cfg?.enabled), builtinPluginManifest(OPENAI_SPEECH_PLUGIN_ID));
    return cfg?.enabled ? plugin : undefined;
  }

  private registerLocalMediaPlugin(next: PluginRegistry, cfg: StoredPlugins[string] | undefined) {
    const plugin = createLocalMediaLibraryPlugin(cfg?.settings);
    const active = Boolean(cfg?.enabled && stringSetting(cfg.settings, 'libraryDir'));
    next.register(plugin, active, builtinPluginManifest(LOCAL_MEDIA_LIBRARY_PLUGIN_ID));
    return active ? plugin : undefined;
  }

  private registerImagePlugin(next: PluginRegistry, cfg: StoredPlugins[string] | undefined) {
    const config = imageSettings(cfg?.settings);
    const plugin = createImagePlugin(config, this.fetchImpl);
    next.register(
      plugin,
      Boolean(cfg?.enabled && config.configured),
      builtinPluginManifest(OPENAI_IMAGE_GEN_PLUGIN_ID),
    );
    return cfg?.enabled ? plugin : undefined;
  }

  private registerPexelsPlugin(next: PluginRegistry, cfg: StoredPlugins[string] | undefined) {
    const config = onlineMediaSettings(cfg?.settings, PEXELS_BASE_URL);
    const plugin = createPexelsPlugin(config, this.fetchImpl, this.redact);
    next.register(
      plugin,
      Boolean(cfg?.enabled && config.configured),
      builtinPluginManifest(PEXELS_MEDIA_PLUGIN_ID),
    );
    return cfg?.enabled ? plugin : undefined;
  }

  private disableAgentTools() {
    // 老 ACP 会话可能仍持有上一份工具定义，配置替换后不能再使用旧密钥。
    for (const id of new Set(this.registry.listAgentTools().map((t) => t.pluginId)))
      this.registry.disable(id);
  }

  /** 关闭插件入口并清空插件句柄。 */
  dispose() {
    this.disableAgentTools();
    this.speechPlugin = undefined;
    this.mediaPlugin = undefined;
    this.pexelsPlugin = undefined;
    this.wikimediaPlugin = undefined;
    this.imagePlugin = undefined;
  }

  /** 将设置页传入的非空配置与原有持久化配置合并；识别凭据只能由原服务沿用。 */
  mergeSettings(
    pluginId: string,
    enabled: boolean,
    incoming: Record<string, string>,
  ): StoredPlugins {
    assertConfigurablePlugin(pluginId);
    const prev = this.stored[pluginId]?.settings ?? {};
    const merged = mergePluginFields(prev, incoming);
    if (pluginId === OPENAI_SPEECH_PLUGIN_ID && !incoming.apiKey?.trim()) {
      const origin = speechOrigin(prev);
      if (!origin || origin !== speechOrigin(merged)) delete merged.apiKey;
    }
    return { ...this.stored, [pluginId]: { enabled, settings: merged } };
  }

  /** 返回当前已启用的插件工具，ACP 工具桥按是否支持确认来选择挂载项。 */
  listAgentTools(): readonly AgentToolDefinition[] {
    return this.registry.listAgentTools().map((tool) => ({
      ...tool,
      invoke: async (input, context) => {
        const current = this.registry
          .listAgentTools()
          .find((entry) => entry.pluginId === tool.pluginId && entry.name === tool.name);
        if (!current) throw new Error('插件已停用或卸载');
        return current.invoke(input, context);
      },
    }));
  }

  activeMediaSource(): MediaSourcePlugin | undefined {
    return this.mediaPlugin;
  }

  private requireMediaSource(pluginId: string): MediaSourcePlugin {
    const plugin = [this.mediaPlugin, this.pexelsPlugin, this.wikimediaPlugin].find(
      (item) => item?.id === pluginId,
    );
    if (!plugin) throw new Error('素材源插件未启用或未配置：' + pluginId);
    return plugin;
  }

  /** 在指定素材源检索预览项，调用方可随任务取消。 */
  async searchMedia(pluginId: string, query: string, signal: AbortSignal) {
    return this.requireMediaSource(pluginId).search(query, signal);
  }

  /** 按素材源与检索项标识获取原件，字节交给主进程入库。 */
  async fetchMedia(pluginId: string, id: string, signal: AbortSignal) {
    return this.requireMediaSource(pluginId).fetch(id, signal);
  }

  /** 供主进程在获得创作者确认后生成媒体，字节交给入库而非直接写入作品。 */
  async generateMedia(pluginId: string, prompt: string, signal: AbortSignal) {
    if (pluginId !== OPENAI_IMAGE_GEN_PLUGIN_ID || !this.imagePlugin)
      throw new Error('生成式媒体插件未启用：' + pluginId);
    return this.imagePlugin.generate(prompt, signal);
  }

  /** 确认框只使用与实际 ASR 请求一致的有效地址，含凭据或查询参数的地址不接受授权。 */
  speechEndpoint() {
    const config = this.stored[OPENAI_SPEECH_PLUGIN_ID];
    if (!config?.enabled) return;
    const base = stringSetting(config.settings, 'baseUrl');
    if (!base && !stringSetting(config.settings, 'apiKey')) return;
    const safe = publicBaseUrl(speechBaseUrl(config.settings));
    if (safe) return new URL(safe + TRANSCRIPTIONS_PATH);
  }

  /** 只探测已保存的识别服务，凭据和地址取自同一份配置。拒绝转发，响应正文立即丢弃。 */
  async testSpeechConnection(signal: AbortSignal) {
    const config = this.stored[OPENAI_SPEECH_PLUGIN_ID];
    if (!config?.enabled) return { ok: false, message: '请先保存云端识别设置' };
    const endpoint = this.speechEndpoint();
    if (!endpoint) return { ok: false, message: '请先填写 API Key 或有效的服务地址' };
    const apiKey = stringSetting(config.settings, 'apiKey');
    const url = new URL(speechBaseUrl(config.settings) + '/models');
    if (url.origin !== endpoint.origin) return { ok: false, message: '请检查服务地址' };
    try {
      const response = await this.fetchImpl(url.href, {
        method: 'GET',
        headers: apiKey ? { authorization: 'Bearer ' + apiKey } : {},
        redirect: 'manual',
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      });
      await response.body?.cancel().catch(() => {});
      if (response.ok) return { ok: true, message: '连接成功' };
      if (response.status === 401 || response.status === 403)
        return { ok: false, message: 'Key 无效或没有权限，请检查后重新填写' };
      return { ok: false, message: `服务暂时不可用（错误码 ${response.status}），请稍后再试` };
    } catch {
      return { ok: false, message: '连不上服务，请检查网络或服务地址' };
    }
  }

  /** 默认使用支持词级对齐的语音插件；仅负责 ASR 词级转写对齐，不参与 TTS 配音。 */
  async alignAudio(audio: PluginMedia, signal: AbortSignal, pluginId = OPENAI_SPEECH_PLUGIN_ID) {
    signal.throwIfAborted();
    if (audio.kind !== 'audio') throw new Error('词级对齐需要音频素材');
    const plugin = pluginId === OPENAI_SPEECH_PLUGIN_ID ? this.speechPlugin : undefined;
    if (!plugin) throw new Error('请先在「语音识别」中启用云端识别');
    const settings = this.stored[OPENAI_SPEECH_PLUGIN_ID]?.settings;
    if (
      plugin.id === OPENAI_SPEECH_PLUGIN_ID &&
      !stringSetting(settings, 'apiKey') &&
      !stringSetting(settings, 'baseUrl')
    )
      throw new Error('请先在「语音识别」中填写 API Key 或服务地址');
    if (!this.speechEndpoint()) throw new Error('语音识别服务地址无效');
    const words = await plugin.align(audio, signal);
    signal.throwIfAborted();
    return words;
  }

  /** 第三方回显进入会话或快照前遮盖当前插件配置中的凭据。 */
  redactSecrets(text: string): string {
    return this.redact(text);
  }

  /** 返回经 SDK 清单契约校验的内置插件清单集合。 */
  manifests(): readonly PluginManifest[] {
    return BUILTIN_PLUGIN_MANIFESTS;
  }

  /** 生成可安全下发给渲染进程的插件状态摘要，严禁包含任何 apiKey 明文。 */
  summaries(): PluginStatusSummary[] {
    const tools = this.registry.listAgentTools();
    const summaries: PluginStatusSummary[] = [
      summarizeOpenAiSpeech(this.stored[OPENAI_SPEECH_PLUGIN_ID]),
      summarizeLocalMedia(this.stored[LOCAL_MEDIA_LIBRARY_PLUGIN_ID]),
      summarizeOpenAiImage(this.stored[OPENAI_IMAGE_GEN_PLUGIN_ID], tools),
      summarizePexelsMedia(this.stored[PEXELS_MEDIA_PLUGIN_ID], tools),
      summarizeWikimediaMedia(Boolean(this.wikimediaPlugin), tools),
      summarizeCosmicScifiPack(),
    ];
    // 公开字段仍可能被手动填上同一份凭据，例如把密钥粘进服务路径。
    for (const summary of summaries) {
      summary.publicSettings = Object.fromEntries(
        Object.entries(summary.publicSettings).filter(
          ([, value]) => this.redactSecrets(value) === value,
        ),
      );
    }
    return summaries;
  }
}
