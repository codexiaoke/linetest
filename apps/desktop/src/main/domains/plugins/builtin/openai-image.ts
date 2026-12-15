import { z } from 'zod';
import type { PluginStatusSummary } from '@linetest/contracts';
import type { AgentToolDefinition, GenerativeMediaPlugin } from '@linetest/plugin-sdk';
import { downloadMedia, fetchOnline, httpUrl, onlineMediaSettings } from '../http-media.js';
import {
  OPENAI_IMAGE_GEN_PLUGIN_ID,
  stringSetting,
  type FetchImpl,
  type PluginSettings,
  type StoredPlugins,
} from '../plugin-ids.js';

const IMAGE_BASE_URL = 'https://api.openai.com/v1';

const generateImageInput = z.strictObject({ prompt: z.string().trim().min(1) });
const imageResult = z.strictObject({
  kind: z.literal('image'),
  filename: z.string(),
  bytes: z.custom<Uint8Array>((value) => value instanceof Uint8Array),
});

export function imageSettings(settings: PluginSettings | undefined) {
  return {
    ...onlineMediaSettings(settings, IMAGE_BASE_URL),
    model: stringSetting(settings, 'model') || 'gpt-image-1',
    size: stringSetting(settings, 'size') || '1536x1024',
  };
}

/** 图片生成工具通过注册表检查确认，直接生成入口仅供已确认的主进程流程使用。 */
export function createImagePlugin(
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
    const response = await fetchOnline(fetchImpl, {
      url: baseUrl + '/images/generations',
      signal,
      label: '图片生成',
      init: {
        method: 'POST',
        headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' },
        body: JSON.stringify({ model, size, ...generateImageInput.parse({ prompt }) }),
        redirect: 'error',
      },
    });
    const { data } = z
      .object({
        data: z
          .array(z.object({ b64_json: z.base64().min(1).optional(), url: httpUrl.optional() }))
          .min(1),
      })
      .parse(await response.json());
    signal.throwIfAborted();
    const result = data[0];
    if (result?.b64_json) {
      return {
        kind: 'image',
        filename: 'generated-image.png',
        bytes: Buffer.from(result.b64_json, 'base64'),
      };
    }
    if (result?.url) {
      const image = await downloadMedia(fetchImpl, {
        rawUrl: result.url,
        signal,
        kind: 'image',
        name: 'generated-image',
        fallback: '.png',
      });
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

/** 构造 OpenAI 兼容图片生成插件的状态摘要。 */
export function summarizeOpenAiImage(
  cfg: StoredPlugins[string] | undefined,
  tools: readonly AgentToolDefinition[],
): PluginStatusSummary {
  const image = imageSettings(cfg?.settings);
  return {
    id: OPENAI_IMAGE_GEN_PLUGIN_ID,
    name: 'OpenAI 兼容图片生成',
    kind: 'generative_media',
    description: '使用创作者配置的接口生成图片，每次工具调用都需要确认。',
    enabled: Boolean(cfg?.enabled),
    configured: image.configured,
    publicSettings: {
      ...(image.baseUrl && { baseUrl: image.baseUrl }),
      model: image.model,
      size: image.size,
    },
    hasSecret: Boolean(image.apiKey),
    tools: tools.filter((t) => t.pluginId === OPENAI_IMAGE_GEN_PLUGIN_ID).map((t) => t.name),
  };
}
