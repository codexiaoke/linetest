import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** 单个存量源码文件的 ESLint 规模与复杂度临时上限（棘轮：只允许收紧，禁止放宽）。 */
export interface EslintFileCaps {
  maxLines?: number;
  maxLinesPerFunction?: number;
  complexity?: number;
  maxDepth?: number;
  maxParams?: number;
  allowDeepRelativeImport?: boolean;
}

/**
 * 架构治理棘轮基线：锁定存量债务，阻止新代码回潮，待各阶段重构完成后清零。
 * 文件不存在时视为空基线（即全仓 100% 严格红线）。
 */
export interface ArchitectureBaseline {
  /** 尚未归入 main 五层的旧文件或旧顶层目录（相对 apps/desktop/src/main）。 */
  legacyMainPaths: string[];
  /** 存量超标目录的直属业务源码文件数上限（相对仓库根）。 */
  directoryMaxFiles: Record<string, number>;
  /** 存量超标 CSS Module 的非空非注释行数上限（相对仓库根）。 */
  cssModuleMaxLines: Record<string, number>;
  /** 存量运行时循环依赖签名列表。 */
  runtimeCycles: string[];
  /** 存量含类型导入的循环依赖签名列表。 */
  typeCycles: string[];
  /** 存量源码文件的 ESLint 规模与复杂度上限（相对仓库根）。 */
  eslint: Record<string, EslintFileCaps>;
}

export const BASELINE_RELATIVE_PATH = 'scripts/architecture-baseline.json';

export function emptyArchitectureBaseline(): ArchitectureBaseline {
  return {
    legacyMainPaths: [],
    directoryMaxFiles: {},
    cssModuleMaxLines: {},
    runtimeCycles: [],
    typeCycles: [],
    eslint: {},
  };
}

/** 读取仓库基线文件；临时测试目录未配置基线时返回空基线。 */
export function loadArchitectureBaseline(root: string): ArchitectureBaseline {
  if (process.env.LINETEST_IGNORE_BASELINE === '1') return emptyArchitectureBaseline();
  const fullPath = join(root, BASELINE_RELATIVE_PATH);
  if (!existsSync(fullPath)) return emptyArchitectureBaseline();
  const raw = JSON.parse(readFileSync(fullPath, 'utf8')) as Partial<ArchitectureBaseline>;
  return {
    legacyMainPaths: Array.isArray(raw.legacyMainPaths) ? raw.legacyMainPaths : [],
    directoryMaxFiles: raw.directoryMaxFiles ?? {},
    cssModuleMaxLines: raw.cssModuleMaxLines ?? {},
    runtimeCycles: Array.isArray(raw.runtimeCycles) ? raw.runtimeCycles : [],
    typeCycles: Array.isArray(raw.typeCycles) ? raw.typeCycles : [],
    eslint: raw.eslint ?? {},
  };
}
