import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import type { ArchitectureBaseline } from './baseline.ts';

/** 单个源码目录直属非测试业务源码文件的默认上限。 */
export const MAX_DIR_SOURCE_FILES = 15;
/** 单个 CSS Module 非空非注释行数的默认上限。 */
export const MAX_CSS_MODULE_LINES = 350;

/** 主进程五层单向依赖权重：只允许高层依赖低层。 */
export const MAIN_LAYER_RANKS: Readonly<Record<string, number>> = {
  infra: 0,
  domains: 1,
  agent: 2,
  workbench: 3,
  app: 4,
};

export interface ImportEdge {
  from: string;
  to: string;
  isTypeOnly: boolean;
}

function toPosix(path: string): string {
  return path.split(sep).join('/');
}

function isTestFile(relPosix: string): boolean {
  return (
    /(?:^|\/)__tests__\//.test(relPosix) ||
    /(?:^|\/)tests\//.test(relPosix) ||
    /\.test\.[cm]?tsx?$/.test(relPosix)
  );
}

function isLegacyMainPath(mainRelPosix: string, legacy: ReadonlySet<string>): boolean {
  if (legacy.has(mainRelPosix)) return true;
  const firstSegment = mainRelPosix.split('/')[0];
  return Boolean(firstSegment && legacy.has(firstSegment + '/'));
}

/** 校验主进程源码文件归属：除根入口 index.ts 与存量基线外，必须落入五层目录。 */
export function mainPlacementViolation(
  mainRel: string,
  legacySet: ReadonlySet<string>,
): string | undefined {
  const posix = toPosix(mainRel);
  if (posix === 'index.ts' || isTestFile(posix) || isLegacyMainPath(posix, legacySet)) return;
  const parts = posix.split('/');
  const layer = parts[0];
  if (!layer || !(layer in MAIN_LAYER_RANKS)) {
    return '主进程源码必须归属 infra / domains / agent / workbench / app 五层目录';
  }
  if (parts.length < 2) return '主进程源码不能平铺在层目录外';
  if (layer === 'domains' && parts.length < 3) {
    return '主进程 domains 下源码必须归属具体业务子域目录';
  }
}

function parseMainLayer(
  mainRelPosix: string,
): { layer: string; domain?: string; inside: string[] } | undefined {
  const parts = mainRelPosix.split('/');
  const layer = parts[0];
  if (!layer || !(layer in MAIN_LAYER_RANKS)) return undefined;
  if (layer === 'domains') {
    const domain = parts[1];
    if (!domain) return undefined;
    return { layer, domain, inside: parts.slice(2) };
  }
  return { layer, inside: parts.slice(1) };
}

function isPublicBarrel(inside: readonly string[]): boolean {
  return (
    inside.length === 0 ||
    (inside.length === 1 && /^index(?:\.(?:tsx?|jsx?|mjs|cjs))?$/.test(inside[0] ?? ''))
  );
}

/** 校验主进程五层间依赖方向及跨子域公开入口约束（仅作用于已入层源码）。 */
export function mainImportViolation(fromMainRel: string, toMainRel: string): string | undefined {
  const fromPosix = toPosix(fromMainRel);
  const toPosixRel = toPosix(toMainRel);
  if (fromPosix === 'index.ts') return;
  const fromInfo = parseMainLayer(fromPosix);
  const toInfo = parseMainLayer(toPosixRel);
  if (!fromInfo || !toInfo) return;
  const fromRank = MAIN_LAYER_RANKS[fromInfo.layer] ?? 0;
  const toRank = MAIN_LAYER_RANKS[toInfo.layer] ?? 0;
  if (fromRank < toRank) {
    return `主进程禁止逆向跨层依赖（${fromInfo.layer} 不能引用 ${toInfo.layer}）`;
  }
  if (
    toInfo.layer === 'domains' &&
    !(fromInfo.layer === 'domains' && fromInfo.domain === toInfo.domain) &&
    !isPublicBarrel(toInfo.inside)
  ) {
    return `跨子域引用主进程 domains/${toInfo.domain} 必须通过其公开入口 index.ts`;
  }
}

function buildAdjacency(
  edges: readonly ImportEdge[],
  runtimeOnly: boolean,
): Map<string, Set<string>> {
  const adjacency = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (runtimeOnly && edge.isTypeOnly) continue;
    let neighbors = adjacency.get(edge.from);
    if (!neighbors) {
      neighbors = new Set();
      adjacency.set(edge.from, neighbors);
    }
    neighbors.add(edge.to);
  }
  return adjacency;
}

/** 使用 Tarjan 强连通分量算法检测有向图中的全部循环依赖，返回规范化签名列表。 */
export function findImportCycles(edges: readonly ImportEdge[], runtimeOnly: boolean): string[] {
  const adjacency = buildAdjacency(edges, runtimeOnly);
  let nextIndex = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[] = [];

  function popComponent(rootNode: string): string[] {
    const component: string[] = [];
    while (stack.length > 0) {
      const member = stack.pop();
      if (!member) break;
      onStack.delete(member);
      component.push(member);
      if (member === rootNode) break;
    }
    return component;
  }

  function visit(node: string): void {
    indices.set(node, nextIndex);
    lowlink.set(node, nextIndex);
    nextIndex += 1;
    stack.push(node);
    onStack.add(node);
    for (const neighbor of adjacency.get(node) ?? []) {
      if (!indices.has(neighbor)) {
        visit(neighbor);
        lowlink.set(node, Math.min(lowlink.get(node) ?? 0, lowlink.get(neighbor) ?? 0));
      } else if (onStack.has(neighbor)) {
        lowlink.set(node, Math.min(lowlink.get(node) ?? 0, indices.get(neighbor) ?? 0));
      }
    }
    if (lowlink.get(node) !== indices.get(node)) return;
    const component = popComponent(node);
    if (component.length > 1 || adjacency.get(node)?.has(node)) {
      cycles.push(component.sort().join(' <-> '));
    }
  }

  for (const node of [...adjacency.keys()].sort()) {
    if (!indices.has(node)) visit(node);
  }
  return cycles.sort();
}

/** 统计 CSS 文件中排除空行与块/行注释后的有效代码行数。 */
export function countCssCodeLines(source: string): number {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ''));
  return stripped.split('\n').filter((line) => line.trim().length > 0).length;
}

/** 检查业务源码目录直属文件密度，防止目录无限平铺。 */
export function checkDirectoryDensity(
  root: string,
  files: readonly string[],
  baseline: ArchitectureBaseline,
): string[] {
  const counts = new Map<string, number>();
  for (const file of files) {
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    const rel = toPosix(relative(root, file));
    if (isTestFile(rel)) continue;
    if (
      !rel.startsWith('packages/') &&
      !rel.startsWith('apps/desktop/src/') &&
      !rel.startsWith('scripts/')
    ) {
      continue;
    }
    const dir = toPosix(dirname(rel));
    counts.set(dir, (counts.get(dir) ?? 0) + 1);
  }
  const violations: string[] = [];
  for (const [dir, count] of [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const cap = baseline.directoryMaxFiles[dir] ?? MAX_DIR_SOURCE_FILES;
    if (count > cap) {
      violations.push(
        `${dir}:1 — 目录直属业务源码过多（${count} 个，上限 ${cap} 个），请按子域拆分目录`,
      );
    }
  }
  return violations;
}

/** 检查 CSS Module 有效行数上限。 */
export function checkCssModuleSizes(
  root: string,
  files: readonly string[],
  baseline: ArchitectureBaseline,
): string[] {
  const violations: string[] = [];
  for (const file of files) {
    if (!file.endsWith('.module.css')) continue;
    const rel = toPosix(relative(root, file));
    const lines = countCssCodeLines(readFileSync(file, 'utf8'));
    const cap = baseline.cssModuleMaxLines[rel] ?? MAX_CSS_MODULE_LINES;
    if (lines > cap) {
      violations.push(
        `${rel}:1 — CSS Module 有效行数超限（${lines} 行，上限 ${cap} 行），请随组件拆分样式`,
      );
    }
  }
  return violations;
}

/** 核对循环依赖结果与棘轮基线：不允许出现任何未在基线中的循环依赖。 */
export function checkCycleViolations(
  edges: readonly ImportEdge[],
  baseline: ArchitectureBaseline,
): string[] {
  const violations: string[] = [];
  const runtimeAllowed = new Set(baseline.runtimeCycles);
  const typeAllowed = new Set(baseline.typeCycles);
  for (const cycle of findImportCycles(edges, true)) {
    if (!runtimeAllowed.has(cycle)) {
      violations.push(`cycle(runtime): ${cycle} — 禁止运行时循环依赖`);
    }
  }
  for (const cycle of findImportCycles(edges, false)) {
    if (!typeAllowed.has(cycle) && !runtimeAllowed.has(cycle)) {
      violations.push(`cycle(type): ${cycle} — 禁止循环依赖（含类型导入）`);
    }
  }
  return violations;
}

/** 校验基线中不再指向实际文件的过期条目（防止重命名后遗留失效豁免）。 */
export function checkBaselinePathsExist(root: string, baseline: ArchitectureBaseline): string[] {
  const violations: string[] = [];
  for (const rel of Object.keys(baseline.eslint)) {
    if (!existsSync(join(root, rel))) {
      violations.push(`${rel}:1 — architecture-baseline.json 残留已删除文件，请执行基线收紧`);
    }
  }
  for (const rel of Object.keys(baseline.cssModuleMaxLines)) {
    if (!existsSync(join(root, rel))) {
      violations.push(`${rel}:1 — architecture-baseline.json 残留已删除样式文件，请执行基线收紧`);
    }
  }
  for (const dir of Object.keys(baseline.directoryMaxFiles)) {
    if (!existsSync(join(root, dir))) {
      violations.push(`${dir}:1 — architecture-baseline.json 残留已删除目录，请执行基线收紧`);
    }
  }
  return violations;
}
