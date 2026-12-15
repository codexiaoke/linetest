import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  agentCacheKey,
  PreferredAgentSchema,
  SessionConfigItemSchema,
  type PreferredAgent,
  type SessionConfigItem,
} from '@linetest/contracts';
import { writeFileAtomic } from '../../infra/atomic-fs.js';

const AgentCatalogCacheSchema = z.strictObject({
  version: z.literal(1).default(1),
  detectedAgents: z.array(PreferredAgentSchema).default([]),
  configs: z.record(z.string(), z.array(SessionConfigItemSchema)).default({}),
  updatedAt: z.record(z.string(), z.string()).default({}),
});

/** 本地通道与模型目录缓存结构。 */
export type AgentCatalogCache = z.infer<typeof AgentCatalogCacheSchema>;

/** 合并新拉取的配置项与上次选中值，刷新模型目录时不丢失用户偏好的模型或思考深度。 */
export function mergeCachedSelection(
  fresh: readonly SessionConfigItem[],
  previous?: readonly SessionConfigItem[],
): SessionConfigItem[] {
  if (!previous?.length) return fresh.map((item) => ({ ...item, options: [...item.options] }));
  return fresh.map((item) => {
    const prev = previous.find((p) => p.id === item.id);
    const keepPrev = prev && item.options.some((o) => o.id === prev.value);
    return {
      ...item,
      value: keepPrev ? prev.value : item.value,
      options: [...item.options],
    };
  });
}

/**
 * 独立的本机 ACP 通道与模型目录缓存（参考 T3 Code providerStatusCache）：
 * 保存在用户配置目录下 `agent-cache.json`，通过原子写落盘；文件缺失或损坏时静默回退空缓存，绝不阻塞启动。
 */
export class AgentCacheStore {
  constructor(private readonly configDir: string) {}
  get path() {
    return join(this.configDir, 'agent-cache.json');
  }
  read(): AgentCatalogCache {
    try {
      const raw = readFileSync(this.path, 'utf8').trim();
      if (!raw) return AgentCatalogCacheSchema.parse({});
      return AgentCatalogCacheSchema.parse(JSON.parse(raw));
    } catch {
      return AgentCatalogCacheSchema.parse({});
    }
  }
  write(cache: AgentCatalogCache): void {
    const parsed = AgentCatalogCacheSchema.parse(cache);
    mkdirSync(this.configDir, { recursive: true, mode: 0o700 });
    writeFileAtomic(this.path, JSON.stringify(parsed, null, 2), { mode: 0o600 });
  }
  /** 判断指定通道缓存是否缺失或已超过有效期（默认 24 小时）。 */
  isStale(
    cache: AgentCatalogCache,
    agent: PreferredAgent,
    maxAgeMs = 24 * 60 * 60 * 1000,
  ): boolean {
    const key = agentCacheKey(agent);
    const items = cache.configs[key];
    if (!items?.length) return true;
    const stamp = cache.updatedAt[key];
    if (!stamp) return true;
    const ts = Date.parse(stamp);
    return Number.isNaN(ts) || Date.now() - ts > maxAgeMs;
  }
}
