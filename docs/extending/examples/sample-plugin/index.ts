import {
  definePluginModule,
  PluginError,
  type MediaSearchItem,
  type MediaSourcePlugin,
  type PluginContext,
  type PluginMedia,
  type PluginTool,
} from '@linetest/plugin-sdk';
import { z } from 'zod';
import { SAMPLE_PLUGIN_MANIFEST } from './manifest.ts';

interface CatalogEntry {
  readonly id: string;
  readonly title: string;
  readonly filename: string;
  readonly svgMarkup: string;
}

const DEMO_CATALOG: readonly CatalogEntry[] = [
  {
    id: 'brand-logo-dark',
    title: '深色品牌标识',
    filename: 'brand-logo-dark.svg',
    svgMarkup: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"></svg>',
  },
  {
    id: 'brand-badge-accent',
    title: '强调色角标徽章',
    filename: 'brand-badge-accent.svg',
    svgMarkup: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"></svg>',
  },
];

const SearchInputSchema = z.strictObject({
  query: z.string().trim().min(1, '检索关键词不能为空').max(80),
});

const SearchOutputSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      id: z.string().min(1),
      title: z.string().min(1),
      kind: z.literal('image'),
    }),
  ),
});

function assertNotAborted(signal: AbortSignal, pluginId: string): void {
  if (signal.aborted) {
    throw new PluginError('CANCELLED', '素材检索已取消', { pluginId });
  }
}

function createSearchTool(
  pluginId: string,
  search: (query: string, signal: AbortSignal) => Promise<readonly MediaSearchItem[]>,
): PluginTool<typeof SearchInputSchema, typeof SearchOutputSchema> {
  return {
    name: 'search_brand_assets',
    description: '按关键词检索示例品牌矢量素材。',
    inputSchema: SearchInputSchema,
    outputSchema: SearchOutputSchema,
    async execute(input, signal) {
      assertNotAborted(signal, pluginId);
      const found = await search(input.query, signal);
      return {
        items: found.map((item) => ({ id: item.id, title: item.title, kind: 'image' as const })),
      };
    },
  };
}

/**
 * 构建带自定义停用钩子的示例素材源插件模块。
 * 通过 `definePluginModule` 立即校验清单和 SDK 兼容性，并在激活期间隔离一切系统句柄。
 */
export function createSampleBrandPluginModule(hooks?: {
  onCleanup?: (step: string) => void;
}) {
  return definePluginModule({
    manifest: SAMPLE_PLUGIN_MANIFEST,
    activate(context: PluginContext): MediaSourcePlugin {
      const prefix = String(context.getSetting('titlePrefix') ?? '');
      const catalog = new Map(DEMO_CATALOG.map((entry) => [entry.id, entry]));

      context.logger.info('示例品牌素材插件已激活', { apiVersion: context.apiVersion });
      context.registerDisposable({
        dispose() {
          catalog.clear();
          hooks?.onCleanup?.('disposable:catalog');
        },
      });

      const search = async (
        query: string,
        signal: AbortSignal,
      ): Promise<readonly MediaSearchItem[]> => {
        assertNotAborted(signal, context.pluginId);
        const keyword = query.trim().toLowerCase();
        if (!keyword) {
          throw new PluginError('INVALID_CONFIG', '检索关键词不能为空', {
            pluginId: context.pluginId,
          });
        }
        return [...catalog.values()]
          .filter(
            (entry) =>
              entry.title.toLowerCase().includes(keyword) ||
              entry.id.toLowerCase().includes(keyword),
          )
          .map((entry) => ({
            id: entry.id,
            title: prefix ? `${prefix}${entry.title}` : entry.title,
            kind: 'image' as const,
          }));
      };

      const fetchAsset = async (id: string, signal: AbortSignal): Promise<PluginMedia> => {
        assertNotAborted(signal, context.pluginId);
        const entry = catalog.get(id);
        if (!entry) {
          throw new PluginError('UNSUPPORTED', `找不到品牌素材：${id}`, {
            pluginId: context.pluginId,
          });
        }
        return {
          filename: entry.filename,
          kind: 'image',
          bytes: new TextEncoder().encode(entry.svgMarkup),
        };
      };

      return {
        id: SAMPLE_PLUGIN_MANIFEST.id,
        kind: 'media_source',
        tools: [createSearchTool(context.pluginId, search)],
        search,
        fetch: fetchAsset,
        dispose() {
          hooks?.onCleanup?.('plugin:dispose');
        },
      };
    },
    deactivate() {
      hooks?.onCleanup?.('module:deactivate');
    },
  });
}

/** 面向默认装配的只读插件模块单例。 */
export const sampleBrandPluginModule = createSampleBrandPluginModule();
