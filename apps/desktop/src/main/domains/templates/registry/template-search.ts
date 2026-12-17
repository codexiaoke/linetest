import {
  TemplateToolSchemas,
  type TemplateCatalogSnapshot,
  type TemplateKind,
  type TemplateSource,
} from '@linetest/contracts';
import type { z } from 'zod';

const searchTool = TemplateToolSchemas.search_templates;
export type TemplateSearchInput = z.input<typeof searchTool.input>;
type ParsedSearch = z.output<typeof searchTool.input>;
type Component = TemplateCatalogSnapshot['components'][number];
type Blueprint = TemplateCatalogSnapshot['blueprints'][number];
type StyleKitEntry = TemplateCatalogSnapshot['styleKits'][number];
type Entry = Component | Blueprint | StyleKitEntry;

export const SOURCE_PRIORITY: Record<TemplateSource, number> = {
  user: 0,
  pack: 1,
  builtin: 2,
  remote: 3,
};

const KIND_ORDER: readonly TemplateKind[] = ['blueprint', 'style_kit', 'component'];

function tokenizeQuery(query: string | undefined): string[] {
  if (!query) return [];
  return query
    .trim()
    .toLowerCase()
    .split(/[\s,，、/]+/u)
    .filter(Boolean);
}

function searchFields(entry: Entry): {
  primary: string[];
  secondary: string[];
} {
  const genres = 'genre' in entry ? [entry.genre] : entry.genres;
  const primary = [entry.id, entry.name, entry.tagline, ...entry.tags].map((t) => t.toLowerCase());
  const secondary = [
    entry.description,
    ...genres,
    ...('category' in entry ? [entry.category, entry.runtime, entry.trackPreference] : []),
  ].map((t) => t.toLowerCase());
  return { primary, secondary };
}

function isActiveCreationEntry(entry: Entry): boolean {
  return !('catalogTier' in entry) || entry.catalogTier !== 'legacy';
}

function passesFilters(entry: Entry, kind: TemplateKind, input: ParsedSearch): boolean {
  if ((input.kind && input.kind !== kind) || (input.source && input.source !== entry.source)) {
    return false;
  }
  if (!isActiveCreationEntry(entry)) return false;
  const genres = 'genre' in entry ? [entry.genre] : entry.genres;
  if (input.genre && !genres.includes(input.genre)) return false;
  if (input.aspectRatio && 'supportedAspectRatios' in entry) {
    return entry.supportedAspectRatios.includes(input.aspectRatio);
  }
  return true;
}

function scoreSingleToken(
  entry: Entry,
  fields: { primary: string[]; secondary: string[] },
  token: string,
): number | undefined {
  const idLower = entry.id.toLowerCase();
  const nameLower = entry.name.toLowerCase();
  if (idLower === token || nameLower === token) return 100;
  if (idLower.startsWith(token) || nameLower.startsWith(token)) return 40;
  if (fields.primary.some((text) => text.includes(token))) return 20;
  if (fields.secondary.some((text) => text.includes(token))) return 8;
  return undefined;
}

function runtimeTieBreak(entry: Entry): number {
  if (!('runtime' in entry)) return 0;
  if (entry.runtime === 'html') return 4;
  if (entry.category === 'principle' || entry.category === 'container') return 3;
  return entry.category === 'overlay' ? 2 : 0;
}

function matchAndScore(
  entry: Entry,
  tokens: readonly string[],
  mode: 'all' | 'partial',
): number | undefined {
  const fields = searchFields(entry);
  let matchedCount = 0;
  let tokenScoreSum = 0;
  for (const token of tokens) {
    const tokenScore = scoreSingleToken(entry, fields, token);
    if (tokenScore === undefined) {
      if (mode === 'all') return undefined;
      continue;
    }
    matchedCount++;
    tokenScoreSum += tokenScore;
  }
  if (mode === 'all') return runtimeTieBreak(entry) + tokenScoreSum;
  if (!matchedCount) return undefined;
  return runtimeTieBreak(entry) + matchedCount * 30 + tokenScoreSum;
}

function summarize(entry: Entry, kind: TemplateKind) {
  const { id, name, tagline, source, tags } = entry;
  return {
    id,
    kind,
    name,
    tagline,
    source,
    tags,
    userPriority: source === 'user',
    genres: 'genre' in entry ? [entry.genre] : entry.genres,
    ...('category' in entry
      ? {
          category: entry.category,
          runtime: entry.runtime,
          trackPreference: entry.trackPreference,
        }
      : {}),
    ...('supportedAspectRatios' in entry
      ? { supportedAspectRatios: entry.supportedAspectRatios }
      : {}),
  };
}

type RankedItem = {
  readonly kind: TemplateKind;
  readonly source: TemplateSource;
  readonly score: number;
  readonly order: number;
  readonly summary: ReturnType<typeof summarize>;
};

function compareRanked(a: RankedItem, b: RankedItem): number {
  return (
    SOURCE_PRIORITY[a.source] - SOURCE_PRIORITY[b.source] || b.score - a.score || a.order - b.order
  );
}

/** 未限定 kind 时按来源分段，并在每段内先为每个匹配层级保留 1 个高分代表，防止画件把风格包与配方活埋。 */
function selectBalanced(sorted: readonly RankedItem[], limit: number, explicitKind: boolean) {
  if (explicitKind || sorted.length <= limit) return sorted.slice(0, limit);
  const picked: RankedItem[] = [];
  const used = new Set<RankedItem>();
  const sources: TemplateSource[] = ['user', 'pack', 'builtin', 'remote'];
  for (const source of sources) {
    const group = sorted.filter((item) => item.source === source);
    if (!group.length) continue;
    for (const kind of KIND_ORDER) {
      if (picked.length >= limit) break;
      const top = group.find((item) => item.kind === kind && !used.has(item));
      if (top) {
        picked.push(top);
        used.add(top);
      }
    }
    for (const item of group) {
      if (picked.length >= limit) break;
      if (used.has(item)) continue;
      picked.push(item);
      used.add(item);
    }
  }
  return picked;
}

/** 统一分词、相关性打分与多层级均衡召回，历史 retired 画件不进入创作搜索。 */
export function searchTemplateCatalog(
  snapshot: TemplateCatalogSnapshot,
  input: TemplateSearchInput,
) {
  const filters = searchTool.input.parse(input);
  const tokens = tokenizeQuery(filters.query);
  const ranked: RankedItem[] = [];
  let order = 0;
  const collect = (list: readonly Entry[], kind: TemplateKind, mode: 'all' | 'partial') => {
    for (const entry of list) {
      if (!passesFilters(entry, kind, filters)) continue;
      const score = matchAndScore(entry, tokens, mode);
      if (score === undefined) continue;
      ranked.push({
        kind,
        source: entry.source,
        score,
        order: order++,
        summary: summarize(entry, kind),
      });
    }
  };
  const collectAllKinds = (mode: 'all' | 'partial') => {
    collect(snapshot.components, 'component', mode);
    collect(snapshot.styleKits, 'style_kit', mode);
    collect(snapshot.blueprints, 'blueprint', mode);
  };
  // 只在整个目录没有全词匹配时放宽，避免其他类别的部分匹配挤掉精确结果。
  collectAllKinds('all');
  if (ranked.length === 0 && tokens.length > 1) collectAllKinds('partial');
  ranked.sort(compareRanked);
  const chosen = selectBalanced(ranked, filters.limit, Boolean(filters.kind));
  return searchTool.output.parse({
    items: chosen.map((item) => item.summary),
    total: ranked.length,
  });
}
