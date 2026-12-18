import type { AppConfig } from '@linetest/contracts';

/** 旧版插件配置键，仅保留用于启动迁移与未迁移遗留字段的凭据脱敏，不再作为独立插件注册。 */
export const MCP_SPEECH_PLUGIN_ID = 'mcp_speech';
export const OPENAI_SPEECH_PLUGIN_ID = 'openai_speech';
export const LOCAL_MEDIA_LIBRARY_PLUGIN_ID = 'local_media_library';
export const OPENAI_IMAGE_GEN_PLUGIN_ID = 'openai_image_gen';
export const PEXELS_MEDIA_PLUGIN_ID = 'pexels_stock_media';
export const WIKIMEDIA_MEDIA_PLUGIN_ID = 'wikimedia_commons_media';
export const COSMIC_SCIFI_PACK_PLUGIN_ID = 'cosmic_scifi_pack';

export type StoredPlugins = AppConfig['plugins'];
export type PluginSettings = NonNullable<StoredPlugins[string]>['settings'];
export type FetchImpl = typeof fetch;

/** 读取字符串形式的插件配置项并去除首尾空白。 */
export function stringSetting(
  settings: PluginSettings | undefined,
  key: string,
  fallback = '',
): string {
  const value = settings?.[key];
  return typeof value === 'string' ? value.trim() : fallback;
}
