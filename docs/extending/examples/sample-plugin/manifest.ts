import { SDK_API_VERSION, type PluginManifest } from '@linetest/plugin-sdk';

const HOST_MAJOR_MINOR = SDK_API_VERSION.split('.').slice(0, 2).join('.');

/** 示例插件的声明式清单：采用按需激活而非启动即加载，并显式声明最小权限集合。 */
export const SAMPLE_PLUGIN_MANIFEST: PluginManifest = {
  id: 'sample_brand_assets',
  name: '示例品牌素材库',
  version: '1.0.0',
  apiVersion: `^${HOST_MAJOR_MINOR}`,
  description: '演示声明式清单、延迟激活、工具校验与受控错误处理的最小素材源插件。',
  author: 'Linetest Community',
  license: 'MIT',
  permissions: ['read_authorized_dir'],
  activationEvents: ['onMediaSearch', 'onTool:search_brand_assets'],
  contributes: {
    slots: ['media_source'],
    tools: ['search_brand_assets'],
  },
};
