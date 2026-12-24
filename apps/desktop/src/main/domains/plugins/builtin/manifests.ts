import { SDK_API_VERSION, validatePluginManifest, type PluginManifest } from '@linetest/plugin-sdk';
import {
  COSMIC_SCIFI_PACK_PLUGIN_ID,
  LOCAL_MEDIA_LIBRARY_PLUGIN_ID,
  OPENAI_IMAGE_GEN_PLUGIN_ID,
  OPENAI_SPEECH_PLUGIN_ID,
  PEXELS_MEDIA_PLUGIN_ID,
  WIKIMEDIA_MEDIA_PLUGIN_ID,
} from '../plugin-ids.js';

const BUILTIN_VERSION = '0.9.4';
const BUILTIN_API = '^' + SDK_API_VERSION.split('.').slice(0, 2).join('.');

const RAW_BUILTIN_MANIFESTS: readonly PluginManifest[] = [
  {
    id: OPENAI_SPEECH_PLUGIN_ID,
    name: 'OpenAI 兼容语音识别',
    version: BUILTIN_VERSION,
    apiVersion: BUILTIN_API,
    description: '调用 OpenAI 兼容转写接口提供词级对齐与字幕转写。',
    author: 'Linetest',
    license: 'MIT',
    permissions: ['network', 'speech_remote'],
    activationEvents: ['onSpeech'],
    contributes: { slots: ['speech'] },
  },
  {
    id: LOCAL_MEDIA_LIBRARY_PLUGIN_ID,
    name: '本地素材库',
    version: BUILTIN_VERSION,
    apiVersion: BUILTIN_API,
    description: '只读索引用户授权的本地媒体目录，供导演检索与入库。',
    author: 'Linetest',
    license: 'MIT',
    permissions: ['read_authorized_dir'],
    activationEvents: ['onMediaSearch', 'onTool:search_local_media'],
    contributes: { slots: ['media_source'], tools: ['search_local_media'] },
  },
  {
    id: OPENAI_IMAGE_GEN_PLUGIN_ID,
    name: 'OpenAI 图像生成',
    version: BUILTIN_VERSION,
    apiVersion: BUILTIN_API,
    description: '按需生成配图并在创作者确认后写入作品素材库。',
    author: 'Linetest',
    license: 'MIT',
    permissions: ['network', 'media_generate'],
    activationEvents: ['onTool:generate_image'],
    contributes: { slots: ['generative_media'], tools: ['generate_image'] },
  },
  {
    id: PEXELS_MEDIA_PLUGIN_ID,
    name: 'Pexels 素材检索',
    version: BUILTIN_VERSION,
    apiVersion: BUILTIN_API,
    description: '检索 Pexels 图片与视频，挑选后下载原件入库。',
    author: 'Linetest',
    license: 'MIT',
    permissions: ['network'],
    activationEvents: ['onMediaSearch', 'onTool:search_stock_media'],
    contributes: { slots: ['media_source'], tools: ['search_stock_media'] },
  },
  {
    id: WIKIMEDIA_MEDIA_PLUGIN_ID,
    name: 'Wikimedia 公共参考图',
    version: BUILTIN_VERSION,
    apiVersion: BUILTIN_API,
    description:
      '免密钥检索维基共享资源（Wikimedia Commons）公共领域与 CC 许可高清历史/人物/地图/科普图片，自动附带作者与许可出处。',
    author: 'Linetest',
    license: 'MIT',
    permissions: ['network'],
    activationEvents: ['onMediaSearch', 'onTool:search_wikimedia_media'],
    contributes: { slots: ['media_source'], tools: ['search_wikimedia_media'] },
  },
  {
    id: COSMIC_SCIFI_PACK_PLUGIN_ID,
    name: '宇宙科幻原语包',
    version: BUILTIN_VERSION,
    apiVersion: BUILTIN_API,
    description: '成片运行时内置的宇宙科幻原语包。',
    author: 'Linetest',
    license: 'MIT',
    permissions: ['scene_render'],
    activationEvents: ['onScenePack'],
    contributes: { slots: ['scene_pack'], scenePacks: ['cosmic_scifi'] },
  },
];

/** 内置插件共用与外部插件完全一致的 SDK 清单契约，启动加载即校验。 */
export const BUILTIN_PLUGIN_MANIFESTS: readonly PluginManifest[] = Object.freeze(
  RAW_BUILTIN_MANIFESTS.map((raw) => Object.freeze(validatePluginManifest(raw))),
);

const MANIFEST_BY_ID = new Map(BUILTIN_PLUGIN_MANIFESTS.map((m) => [m.id, m]));

/** 按内置插件 ID 获取已校验的声明式清单。 */
export function builtinPluginManifest(id: string): PluginManifest {
  const manifest = MANIFEST_BY_ID.get(id);
  if (!manifest) throw new Error('未知内置插件清单：' + id);
  return manifest;
}
