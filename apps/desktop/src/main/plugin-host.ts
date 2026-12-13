import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path';
import { z } from 'zod';
import {
  TICKS_PER_SECOND,
  type AppConfig,
  type AssetRecord,
  type PluginStatusSummary,
} from '@linetest/contracts';
import {
  PluginRegistry,
  type AgentToolDefinition,
  type GenerativeMediaPlugin,
  type MediaSearchItem,
  type MediaSourcePlugin,
  type PluginMedia,
  type SpeechPlugin,
} from '@linetest/plugin-sdk';
import { mediaMime } from './asset-ingest.js';
import { parseArgsString } from './mcp-speech-client.js';

/** 旧版插件配置键，仅保留用于启动迁移与未迁移遗留字段的凭据脱敏，不再作为独立插件注册。 */
export const MCP_SPEECH_PLUGIN_ID = 'mcp_speech';
export const OPENAI_SPEECH_PLUGIN_ID = 'openai_speech';
export const LOCAL_MEDIA_LIBRARY_PLUGIN_ID = 'local_media_library';
export const OPENAI_IMAGE_GEN_PLUGIN_ID = 'openai_image_gen';
export const PEXELS_MEDIA_PLUGIN_ID = 'pexels_stock_media';
export const COSMIC_SCIFI_PACK_PLUGIN_ID = 'cosmic_scifi_pack';

type StoredPlugins = AppConfig['plugins'];
type Settings = NonNullable<StoredPlugins[string]>['settings'];
type FetchImpl = typeof fetch;

const REDACTED = '[REDACTED]';
const SECRET_SETTING = /api[-_]?key|token|secret/i;
const SECRET_ARGUMENT = /^(?:--(?:api[-_]?key|token|secret)|-k)(?:=(.*))?$/is;

function stringSetting(settings: Settings | undefined, key: string, fallback = '') {
  const value = settings?.[key];
  return typeof value === 'string' ? value.trim() : fallback;
}

function settingSecrets(value: unknown, sensitive = false): string[] {
  if (typeof value === 'string') return sensitive && value.trim() ? [value.trim()] : [];
  if (value && typeof value === 'object')
    return Object.entries(value).flatMap(([key, child]) =>
      settingSecrets(child, sensitive || SECRET_SETTING.test(key)),
    );
  return [];
}

function secretPattern(plugins: StoredPlugins) {
  const secrets = Object.values(plugins).flatMap(({ settings }) => settingSecrets(settings));
  const args = parseArgsString(stringSetting(plugins[MCP_SPEECH_PLUGIN_ID]?.settings, 'args'));
  for (const [index, arg] of args.entries()) {
    const match = SECRET_ARGUMENT.exec(arg);
    if (!match) continue;
    const secret = match[1] ?? args[index + 1];
    if (secret) secrets.push(secret);
  }
  if (!secrets.length) return;
  // 先匹配较长凭据，避免凭据互相包含时只掩盖前缀。替换后的标记也可安全再次处理。
  const terms = [...new Set([REDACTED, ...secrets])]
    .sort((a, b) => b.length - a.length)
    .map((secret) => secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(terms.join('|'), 'g');
}

function speechBaseUrl(settings: Settings | undefined) {
  return (stringSetting(settings, 'baseUrl') || 'https://api.openai.com/v1').replace(/\/+$/, '');
}

const TRANSCRIPTIONS_PATH = '/audio/transcriptions';

/** 与配音配置档一致，凭据只绑定实际请求的协议、主机和有效端口，默认地址也参与比较。 */
function speechOrigin(settings: Settings) {
  const base = publicBaseUrl(speechBaseUrl(settings));
  return base ? new URL(base + TRANSCRIPTIONS_PATH).origin : undefined;
}

/** 只传递 HTTP 状态码，不保留响应正文或请求头。 */
export class RecognitionHttpError extends Error {
  constructor(readonly status: number) {
    super(status === 401 || status === 403 ? '语音识别鉴权失败' : '语音识别服务返回错误');
  }
}

/** 将云端返回的秒数换算为单调的词级刻度，句段时间仅用于归组，不裁剪跨界词。 */
function parseAlignedWords(payload: unknown) {
  const { words, segments } = z
    .object({
      // 兼容只提供词表或没有有效句段时间的服务。
      segments: z
        .array(z.object({ start: z.number().nonnegative(), end: z.number().nonnegative() }))
        .catch([]),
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
    .parse(payload);
  const ranges = segments.filter(({ start, end }) => end > start).sort((a, b) => a.start - b.start);
  // 用相邻句段间隙的中点划界。词按中点就近归属，跨界或落在空隙里的词也只保留一次。
  const boundaries = ranges
    .slice(1)
    .map(({ start }, i) =>
      Math.round((((ranges[i]?.end ?? start) + start) * TICKS_PER_SECOND) / 2),
    );
  let segmentIndex = 0;
  let cursor = 0;
  return words.flatMap((item, index) => {
    const text = item.word.trim();
    if (!text) return [];
    const startTick = Math.max(cursor, Math.round(item.start * TICKS_PER_SECOND));
    const endTick = Math.max(startTick + 1, Math.round(item.end * TICKS_PER_SECOND));
    cursor = endTick;
    const midpointTick = (startTick + endTick) / 2;
    let boundaryTick = boundaries[segmentIndex];
    while (boundaryTick !== undefined && midpointTick >= boundaryTick) {
      segmentIndex++;
      boundaryTick = boundaries[segmentIndex];
    }
    return [
      {
        id: 'asr-' + index,
        text,
        startTick,
        endTick,
        ...(ranges.length > 0 && { segmentIndex }),
      },
    ];
  });
}

/** 根据 OpenAI 兼容语音接口构建 SpeechPlugin，支持 TTS 合成与 Whisper 词级对齐。 */
function createOpenAiSpeechPlugin(
  rawSettings: Settings | undefined,
  fetchImpl: FetchImpl,
): SpeechPlugin {
  const baseUrl = speechBaseUrl(rawSettings);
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
      if (!response.ok) throw new Error(`语音插件合成失败 (${response.status})`);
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
      form.append(
        'file',
        new Blob([copy.buffer], { type: mediaMime(audio.filename) }),
        audio.filename,
      );
      form.append('model', asrModel);
      form.append('response_format', 'verbose_json');
      form.append('timestamp_granularities[]', 'word');
      form.append('timestamp_granularities[]', 'segment');
      const headers: Record<string, string> = {};
      if (apiKey) headers.authorization = 'Bearer ' + apiKey;
      const response = await fetchImpl(baseUrl + TRANSCRIPTIONS_PATH, {
        method: 'POST',
        headers,
        body: form,
        signal,
        // 录音的同意仅对当前服务有效，禁止跟随任何重定向。
        redirect: 'manual',
      });
      if (response.status >= 300 && response.status < 400)
        throw new Error('识别服务返回重定向，已拒绝转发录音');
      if (!response.ok) throw new RecognitionHttpError(response.status);
      return parseAlignedWords(await response.json());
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
function createLocalMediaLibraryPlugin(rawSettings: Settings | undefined): MediaSourcePlugin {
  const libraryDir = stringSetting(rawSettings, 'libraryDir');
  const searchInput = z.strictObject({
    query: z.string().default(''),
    limit: z.number().int().min(1).max(50).default(20),
  });
  const searchOutput = z.strictObject({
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

const IMAGE_BASE_URL = 'https://api.openai.com/v1';
const PEXELS_BASE_URL = 'https://api.pexels.com';
const generateImageInput = z.strictObject({ prompt: z.string().trim().min(1) });
const imageResult = z.strictObject({
  kind: z.literal('image'),
  filename: z.string(),
  bytes: z.custom<Uint8Array>((value) => value instanceof Uint8Array),
});
const httpUrl = z.url({ protocol: /^https?$/ }).refine((value) => {
  const url = URL.parse(value);
  return url && !url.username && !url.password;
});
const stockSearchInput = z.strictObject({
  query: z.string().trim().min(1),
  limit: z.int().min(1).max(50).default(20),
});
const stockSearchOutput = z.strictObject({
  items: z.array(
    z.strictObject({
      id: z.string(),
      title: z.string(),
      kind: z.enum(['image', 'video']),
      previewUrl: httpUrl,
    }),
  ),
});
const pexelsPhoto = z.object({
  id: z.int().positive(),
  alt: z.string().nullish(),
  src: z.object({
    original: httpUrl,
    medium: httpUrl.optional(),
  }),
});
const pexelsVideo = z.object({
  id: z.int().positive(),
  image: httpUrl,
});
const pexelsVideoDetails = z.object({
  video_files: z.array(
    z.object({
      file_type: z.string().nullish(),
      link: httpUrl,
      width: z.number().nullish(),
      height: z.number().nullish(),
    }),
  ),
});

/** 服务地址与凭据分字段保存，禁止把 URL 中的认证信息复制到快照。 */
function publicBaseUrl(value: string) {
  const parsed = httpUrl.safeParse(value);
  if (!parsed.success) return undefined;
  const { search, hash } = new URL(parsed.data);
  return search || hash ? undefined : parsed.data.replace(/\/+$/, '');
}

function onlineMediaSettings(settings: Settings | undefined, defaultBaseUrl: string) {
  const apiKey = stringSetting(settings, 'apiKey');
  const baseUrl = publicBaseUrl(stringSetting(settings, 'baseUrl') || defaultBaseUrl);
  return {
    apiKey,
    baseUrl,
    configured: Boolean(apiKey && baseUrl),
    requireAccess() {
      if (!apiKey) throw new Error('请先在设置中配置此插件的 API 密钥');
      if (!baseUrl) throw new Error('插件服务地址须为不含凭据、查询参数及片段的 HTTP(S) URL');
      return { apiKey, baseUrl };
    },
  };
}

function imageSettings(settings: Settings | undefined) {
  return {
    ...onlineMediaSettings(settings, IMAGE_BASE_URL),
    model: stringSetting(settings, 'model') || 'gpt-image-1',
    size: stringSetting(settings, 'size') || '1536x1024',
  };
}

async function fetchOnline(
  fetchImpl: FetchImpl,
  url: string,
  signal: AbortSignal,
  label: string,
  init?: RequestInit,
) {
  signal.throwIfAborted();
  const response = await fetchImpl(url, { ...init, signal });
  signal.throwIfAborted();
  // 服务端错误正文可能回显鉴权信息，不经工作台和 ACP 返回。
  if (!response.ok) throw new Error(`${label}失败 (${response.status})`);
  return response;
}

async function downloadMedia(
  fetchImpl: FetchImpl,
  rawUrl: string,
  signal: AbortSignal,
  kind: 'image' | 'video',
  name: string,
  fallback: string,
): Promise<PluginMedia> {
  const url = httpUrl.parse(rawUrl);
  // CDN 请求没有 API 鉴权头；按支持的扩展名交给素材入库入口。
  const response = await fetchOnline(fetchImpl, url, signal, '媒体下载');
  const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  const extensionByMime = new Map([
    ['image/png', '.png'],
    ['image/jpeg', '.jpg'],
    ['image/webp', '.webp'],
    ['video/mp4', '.mp4'],
  ]);
  const pathExtension = extname(new URL(url).pathname).toLowerCase();
  const extension =
    mime && mime !== 'application/octet-stream'
      ? mime.startsWith(kind + '/') && extensionByMime.get(mime)
      : mediaMime('media' + pathExtension)?.startsWith(kind + '/')
        ? pathExtension
        : fallback;
  if (!extension) throw new Error('下载的媒体格式不受支持');
  const bytes = new Uint8Array(await response.arrayBuffer());
  signal.throwIfAborted();
  if (!bytes.length) throw new Error('下载的媒体内容为空');
  return { kind, filename: name + extension, bytes };
}

/** 图片生成工具通过注册表检查确认，直接生成入口仅供已确认的主进程流程使用。 */
function createImagePlugin(
  settings: ReturnType<typeof imageSettings>,
  fetchImpl: FetchImpl,
): GenerativeMediaPlugin {
  async function generate(
    prompt: string,
    signal: AbortSignal,
  ): Promise<z.infer<typeof imageResult>> {
    signal.throwIfAborted();
    const { apiKey, baseUrl } = settings.requireAccess();
    const { model, size } = settings;
    const response = await fetchOnline(
      fetchImpl,
      baseUrl + '/images/generations',
      signal,
      '图片生成',
      {
        method: 'POST',
        headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' },
        body: JSON.stringify({ model, size, ...generateImageInput.parse({ prompt }) }),
        redirect: 'error',
      },
    );
    const { data } = z
      .object({
        data: z
          .array(z.object({ b64_json: z.base64().min(1).optional(), url: httpUrl.optional() }))
          .min(1),
      })
      .parse(await response.json());
    signal.throwIfAborted();
    const result = data[0];
    if (result?.b64_json)
      return {
        kind: 'image',
        filename: 'generated-image.png',
        bytes: Buffer.from(result.b64_json, 'base64'),
      };
    if (result?.url) {
      const image = await downloadMedia(
        fetchImpl,
        result.url,
        signal,
        'image',
        'generated-image',
        '.png',
      );
      return { ...image, kind: 'image' };
    }
    throw new Error('图片生成接口未返回图片');
  }
  return {
    id: OPENAI_IMAGE_GEN_PLUGIN_ID,
    kind: 'generative_media',
    requiresConfirmation: true,
    tools: [
      {
        name: 'generate_image',
        description: '按提示生成一张图片，须经创作者确认。',
        inputSchema: generateImageInput,
        outputSchema: imageResult,
        requiresConfirmation: true,
        async execute(input, signal) {
          const { prompt } = generateImageInput.parse(input);
          return generate(prompt, signal);
        },
      },
    ],
    generate,
  };
}

/** 图片与视频标识分开命名，下载可在重启后重新查询原件，无需保留检索缓存。 */
function createPexelsPlugin(
  settings: ReturnType<typeof onlineMediaSettings>,
  fetchImpl: FetchImpl,
  redactTitle: (text: string) => string,
): MediaSourcePlugin {
  async function request(path: string, signal: AbortSignal) {
    const { apiKey, baseUrl } = settings.requireAccess();
    const apiBase = baseUrl.endsWith('/v1') ? baseUrl : baseUrl + '/v1';
    const response = await fetchOnline(fetchImpl, apiBase + path, signal, 'Pexels 请求', {
      headers: { authorization: apiKey },
      redirect: 'error',
    });
    const value: unknown = await response.json();
    signal.throwIfAborted();
    return value;
  }

  const plugin: MediaSourcePlugin = {
    id: PEXELS_MEDIA_PLUGIN_ID,
    kind: 'media_source',
    tools: [
      {
        name: 'search_stock_media',
        description: '在 Pexels 检索图片和视频，返回素材标识和预览地址。',
        inputSchema: stockSearchInput,
        outputSchema: stockSearchOutput,
        async execute(input, signal) {
          const { query, limit } = stockSearchInput.parse(input);
          return { items: (await search(query, signal)).slice(0, limit) };
        },
      },
    ],
    search,
    async fetch(id, signal) {
      signal.throwIfAborted();
      settings.requireAccess();
      const match = /^(image|video):([1-9][0-9]*)$/.exec(id);
      if (!match) throw new Error('无效的 Pexels 素材标识');
      const [, kind, number] = match;
      if (kind === 'image') {
        const photo = pexelsPhoto.parse(await request('/photos/' + number, signal));
        return downloadMedia(
          fetchImpl,
          photo.src.original,
          signal,
          'image',
          'pexels-photo-' + number,
          '.jpg',
        );
      }
      const video = pexelsVideoDetails.parse(await request('/videos/videos/' + number, signal));
      const original = video.video_files
        .filter((file) => file.file_type === 'video/mp4')
        .sort((a, b) => (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0))[0];
      if (!original) throw new Error('Pexels 未返回可下载的 MP4 原件');
      return downloadMedia(
        fetchImpl,
        original.link,
        signal,
        'video',
        'pexels-video-' + number,
        '.mp4',
      );
    },
  };
  async function search(query: string, signal: AbortSignal) {
    signal.throwIfAborted();
    settings.requireAccess();
    const input = stockSearchInput.parse({ query });
    const qs = new URLSearchParams({ query: input.query, per_page: '25' });
    const [photos, videos] = await Promise.all([
      request('/search?' + qs, signal).then((data) =>
        z.object({ photos: z.array(pexelsPhoto) }).parse(data),
      ),
      request('/videos/search?' + qs, signal).then((data) =>
        z.object({ videos: z.array(pexelsVideo) }).parse(data),
      ),
    ]);
    signal.throwIfAborted();
    const images = photos.photos.map(({ id, alt, src }) => ({
      id: 'image:' + id,
      title: redactTitle(alt?.trim() || 'Pexels 图片 #' + id),
      kind: 'image' as const,
      previewUrl: src.medium ?? src.original,
    }));
    const clips = videos.videos.map(({ id, image }) => ({
      id: 'video:' + id,
      title: 'Pexels 视频 #' + id,
      kind: 'video' as const,
      previewUrl: image,
    }));
    // 交错保留两类的相关性排序，限制总条数时也能看到两类结果。
    const items: z.infer<typeof stockSearchOutput>['items'] = [];
    for (let i = 0; i < Math.max(images.length, clips.length); i++) {
      const image = images[i];
      const clip = clips[i];
      if (image) items.push(image);
      if (clip) items.push(clip);
    }
    return items;
  }
  return plugin;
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
    const pattern = secretPattern(plugins);
    this.redact = pattern ? (text) => text.replace(pattern, () => REDACTED) : (text) => text;
    const next = new PluginRegistry();

    const speechCfg = plugins[OPENAI_SPEECH_PLUGIN_ID];
    const speech = createOpenAiSpeechPlugin(speechCfg?.settings, this.fetchImpl);
    next.register(speech, Boolean(speechCfg?.enabled));
    this.speechPlugin = speechCfg?.enabled ? speech : undefined;

    const mediaCfg = plugins[LOCAL_MEDIA_LIBRARY_PLUGIN_ID];
    const media = createLocalMediaLibraryPlugin(mediaCfg?.settings);
    const hasDir = Boolean(stringSetting(mediaCfg?.settings, 'libraryDir'));
    next.register(media, Boolean(mediaCfg?.enabled && hasDir));
    this.mediaPlugin = mediaCfg?.enabled && hasDir ? media : undefined;

    const imageCfg = plugins[OPENAI_IMAGE_GEN_PLUGIN_ID];
    const imageConfig = imageSettings(imageCfg?.settings);
    const image = createImagePlugin(imageConfig, this.fetchImpl);
    next.register(image, Boolean(imageCfg?.enabled && imageConfig.configured));
    this.imagePlugin = imageCfg?.enabled ? image : undefined;

    const pexelsCfg = plugins[PEXELS_MEDIA_PLUGIN_ID];
    const pexelsConfig = onlineMediaSettings(pexelsCfg?.settings, PEXELS_BASE_URL);
    const pexels = createPexelsPlugin(pexelsConfig, this.fetchImpl, this.redact);
    next.register(pexels, Boolean(pexelsCfg?.enabled && pexelsConfig.configured));
    this.pexelsPlugin = pexelsCfg?.enabled ? pexels : undefined;

    this.disableAgentTools();
    this.registry = next;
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
    this.imagePlugin = undefined;
  }

  /** 将设置页传入的非空配置与原有持久化配置合并；识别凭据只能由原服务沿用。 */
  mergeSettings(
    pluginId: string,
    enabled: boolean,
    incoming: Record<string, string>,
  ): StoredPlugins {
    if (pluginId === COSMIC_SCIFI_PACK_PLUGIN_ID) throw new Error('内置原语包配置为只读');
    if (pluginId === MCP_SPEECH_PLUGIN_ID) {
      throw new Error('本地 MCP 语音已统一至「设置 → 配音」配置档管理，请前往配音设置修改');
    }
    if (
      pluginId !== OPENAI_SPEECH_PLUGIN_ID &&
      pluginId !== LOCAL_MEDIA_LIBRARY_PLUGIN_ID &&
      pluginId !== OPENAI_IMAGE_GEN_PLUGIN_ID &&
      pluginId !== PEXELS_MEDIA_PLUGIN_ID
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
        if (value) merged[k] = value;
      } else if (value) {
        merged[k] = value;
      } else {
        delete merged[k];
      }
    }
    if (pluginId === OPENAI_SPEECH_PLUGIN_ID && !incoming.apiKey?.trim()) {
      const origin = speechOrigin(prev);
      if (!origin || origin !== speechOrigin(merged)) delete merged.apiKey;
    }
    return {
      ...this.stored,
      [pluginId]: { enabled, settings: merged },
    };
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
    const plugin =
      pluginId === LOCAL_MEDIA_LIBRARY_PLUGIN_ID
        ? this.mediaPlugin
        : pluginId === PEXELS_MEDIA_PLUGIN_ID
          ? this.pexelsPlugin
          : undefined;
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

  /** 生成可安全下发给渲染进程的插件状态摘要，严禁包含任何 apiKey 明文。 */
  summaries(): PluginStatusSummary[] {
    const speechCfg = this.stored[OPENAI_SPEECH_PLUGIN_ID];
    const speechSettings = speechCfg?.settings;
    const hasApiKey = Boolean(stringSetting(speechSettings, 'apiKey'));
    const baseUrl = stringSetting(speechSettings, 'baseUrl');
    const safeBaseUrl = publicBaseUrl(baseUrl);
    const ttsModel = stringSetting(speechSettings, 'ttsModel');
    const voice = stringSetting(speechSettings, 'voice');
    const asrModel = stringSetting(speechSettings, 'asrModel');

    const mediaCfg = this.stored[LOCAL_MEDIA_LIBRARY_PLUGIN_ID];
    const libraryDir = stringSetting(mediaCfg?.settings, 'libraryDir');

    const imageCfg = this.stored[OPENAI_IMAGE_GEN_PLUGIN_ID];
    const image = imageSettings(imageCfg?.settings);
    const pexelsCfg = this.stored[PEXELS_MEDIA_PLUGIN_ID];
    const pexels = onlineMediaSettings(pexelsCfg?.settings, PEXELS_BASE_URL);
    const tools = this.registry.listAgentTools();

    const summaries: PluginStatusSummary[] = [
      {
        id: OPENAI_SPEECH_PLUGIN_ID,
        name: 'OpenAI 兼容语音对齐（ASR）',
        kind: 'speech',
        description:
          '接入 OpenAI 或任意兼容 Whisper 服务，为自录口播与音频素材生成词级字幕时间戳。',
        enabled: Boolean(speechCfg?.enabled),
        configured: (hasApiKey && !baseUrl) || Boolean(safeBaseUrl),
        publicSettings: {
          ...(safeBaseUrl ? { baseUrl: safeBaseUrl } : {}),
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
      {
        id: OPENAI_IMAGE_GEN_PLUGIN_ID,
        name: 'OpenAI 兼容图片生成',
        kind: 'generative_media',
        description: '使用创作者配置的接口生成图片，每次工具调用都需要确认。',
        enabled: Boolean(imageCfg?.enabled),
        configured: image.configured,
        publicSettings: {
          ...(image.baseUrl && { baseUrl: image.baseUrl }),
          model: image.model,
          size: image.size,
        },
        hasSecret: Boolean(image.apiKey),
        tools: tools.filter((t) => t.pluginId === OPENAI_IMAGE_GEN_PLUGIN_ID).map((t) => t.name),
      },
      {
        id: PEXELS_MEDIA_PLUGIN_ID,
        name: 'Pexels 素材检索',
        kind: 'media_source',
        description: '检索 Pexels 图片与视频，挑选后可下载原件。',
        enabled: Boolean(pexelsCfg?.enabled),
        configured: pexels.configured,
        publicSettings: pexels.baseUrl ? { baseUrl: pexels.baseUrl } : {},
        hasSecret: Boolean(pexels.apiKey),
        tools: tools.filter((t) => t.pluginId === PEXELS_MEDIA_PLUGIN_ID).map((t) => t.name),
      },
      {
        id: COSMIC_SCIFI_PACK_PLUGIN_ID,
        name: '宇宙科幻原语包',
        kind: 'scene_pack',
        description: '成片运行时内置的宇宙科幻原语包。',
        enabled: true,
        configured: true,
        publicSettings: {},
        hasSecret: false,
        tools: [],
      },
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
