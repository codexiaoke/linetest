import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path';
import { z } from 'zod';
import type { AssetRecord, PluginStatusSummary } from '@linetest/contracts';
import type { MediaSearchItem, MediaSourcePlugin } from '@linetest/plugin-sdk';
import { mediaMime } from '../../media/index.js';
import {
  LOCAL_MEDIA_LIBRARY_PLUGIN_ID,
  stringSetting,
  type PluginSettings,
  type StoredPlugins,
} from '../plugin-ids.js';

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
      const mediaKind = mime?.split('/')[0];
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

/** 本机自定义素材库检索插件：仅在创作者配置的根目录内只读检索并向 ACP 暴露检索工具。 */
export function createLocalMediaLibraryPlugin(
  rawSettings: PluginSettings | undefined,
): MediaSourcePlugin {
  const libraryDir = stringSetting(rawSettings, 'libraryDir');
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

/** 构造本地素材库检索插件的状态摘要。 */
export function summarizeLocalMedia(cfg: StoredPlugins[string] | undefined): PluginStatusSummary {
  const libraryDir = stringSetting(cfg?.settings, 'libraryDir');
  return {
    id: LOCAL_MEDIA_LIBRARY_PLUGIN_ID,
    name: '本地素材库检索',
    kind: 'media_source',
    description:
      '指定本机常用素材文件夹，自动向右侧 ACP 智能体挂载 `search_media_library` 只读检索工具。',
    enabled: Boolean(cfg?.enabled),
    configured: Boolean(libraryDir),
    publicSettings: libraryDir ? { libraryDir } : {},
    hasSecret: false,
    tools: cfg?.enabled && libraryDir ? ['search_media_library'] : [],
  };
}
