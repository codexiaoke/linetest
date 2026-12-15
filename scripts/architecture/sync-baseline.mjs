import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { BASELINE_RELATIVE_PATH, emptyArchitectureBaseline } from './baseline.ts';
import { MAX_CSS_MODULE_LINES, MAX_DIR_SOURCE_FILES, countCssCodeLines } from './checks.ts';
import { checkBoundaries } from '../check-boundaries.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const baselineFile = join(root, BASELINE_RELATIVE_PATH);
const initMode = process.argv.includes('--init');

function toPosix(path) {
  return path.split(sep).join('/');
}

function collectLegacyMainPaths() {
  const mainDir = join(root, 'apps/desktop/src/main');
  const entries = readdirSync(mainDir, { withFileTypes: true });
  const allowed = new Set([
    'index.ts',
    '__tests__',
    'infra',
    'domains',
    'agent',
    'workbench',
    'app',
  ]);
  const result = [];
  for (const entry of entries) {
    if (allowed.has(entry.name)) continue;
    if (entry.isDirectory()) result.push(entry.name + '/');
    else if (/\.[cm]?tsx?$/.test(entry.name)) result.push(entry.name);
  }
  return result.sort();
}

function scanDirectoryAndCssCaps() {
  const ignored = new Set([
    '.git',
    '.build',
    'node_modules',
    'out',
    'dist',
    'coverage',
    '.vite',
    'vendor',
    'website',
    'native',
  ]);
  const dirCounts = new Map();
  const cssMax = {};
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (ignored.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      const rel = toPosix(relative(root, full));
      if (rel.endsWith('.module.css')) {
        const lines = countCssCodeLines(readFileSync(full, 'utf8'));
        if (lines > MAX_CSS_MODULE_LINES) cssMax[rel] = lines;
        continue;
      }
      if (!/\.[cm]?[jt]sx?$/.test(rel)) continue;
      if (/(?:^|\/)(?:__tests__|tests)\//.test(rel) || /\.test\.[cm]?tsx?$/.test(rel)) continue;
      if (
        !rel.startsWith('packages/') &&
        !rel.startsWith('apps/desktop/src/') &&
        !rel.startsWith('scripts/')
      )
        continue;
      const d = toPosix(dirname(rel));
      dirCounts.set(d, (dirCounts.get(d) ?? 0) + 1);
    }
  }
  walk(root);
  const directoryMaxFiles = {};
  for (const [dir, count] of [...dirCounts.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (count > MAX_DIR_SOURCE_FILES) directoryMaxFiles[dir] = count;
  }
  return { directoryMaxFiles, cssModuleMaxLines: cssMax };
}

function parseRuleMetric(ruleId, message) {
  const numMatch = /\((\d+)\)|of (\d+)|too deeply \((\d+)\)|too many parameters \((\d+)\)/.exec(
    message,
  );
  const raw = numMatch?.slice(1).find(Boolean);
  if (raw) return Number(raw);
  if (ruleId === 'no-restricted-imports') return true;
  return undefined;
}

function collectEslintCaps() {
  const run = spawnSync(
    process.execPath,
    [join(root, 'node_modules/eslint/bin/eslint.js'), '.', '--format', 'json'],
    {
      cwd: root,
      env: { ...process.env, LINETEST_IGNORE_BASELINE: '1' },
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (!run.stdout) throw new Error(`ESLint 基线扫描失败：${run.stderr}`);
  const reports = JSON.parse(run.stdout);
  const ruleKeyMap = {
    'max-lines': 'maxLines',
    'max-lines-per-function': 'maxLinesPerFunction',
    complexity: 'complexity',
    'max-depth': 'maxDepth',
    'max-params': 'maxParams',
    'no-restricted-imports': 'allowDeepRelativeImport',
  };
  const caps = {};
  for (const report of reports) {
    const rel = toPosix(relative(root, report.filePath));
    for (const msg of report.messages) {
      const key = ruleKeyMap[msg.ruleId];
      if (!key) continue;
      const metric = parseRuleMetric(msg.ruleId, msg.message);
      if (metric === undefined) continue;
      const current = (caps[rel] ??= {});
      if (metric === true) current[key] = true;
      else current[key] = Math.max(current[key] ?? 0, metric);
    }
  }
  return Object.fromEntries(Object.entries(caps).sort((a, b) => a[0].localeCompare(b[0])));
}

function collectCycles() {
  const prev = process.env.LINETEST_IGNORE_BASELINE;
  process.env.LINETEST_IGNORE_BASELINE = '1';
  const violations = checkBoundaries(root);
  if (prev === undefined) delete process.env.LINETEST_IGNORE_BASELINE;
  else process.env.LINETEST_IGNORE_BASELINE = prev;
  const runtimeCycles = [];
  const typeCycles = [];
  for (const v of violations) {
    if (v.startsWith('cycle(runtime): ')) {
      runtimeCycles.push(v.slice('cycle(runtime): '.length).split(' — ')[0]);
    } else if (v.startsWith('cycle(type): ')) {
      typeCycles.push(v.slice('cycle(type): '.length).split(' — ')[0]);
    }
  }
  return { runtimeCycles: runtimeCycles.sort(), typeCycles: typeCycles.sort() };
}

function tightenRecord(existing, measured) {
  const next = {};
  for (const [key, oldVal] of Object.entries(existing)) {
    const curVal = measured[key];
    if (curVal === undefined) continue;
    next[key] = Math.min(oldVal, curVal);
  }
  return next;
}

function tightenEslint(existing, measured) {
  const next = {};
  for (const [file, oldCaps] of Object.entries(existing)) {
    const curCaps = measured[file];
    if (!curCaps) continue;
    const merged = {};
    for (const [rule, oldVal] of Object.entries(oldCaps)) {
      const curVal = curCaps[rule];
      if (curVal === undefined) continue;
      merged[rule] =
        typeof oldVal === 'number' && typeof curVal === 'number'
          ? Math.min(oldVal, curVal)
          : curVal;
    }
    if (Object.keys(merged).length > 0) next[file] = merged;
  }
  return next;
}

const measured = {
  legacyMainPaths: collectLegacyMainPaths(),
  ...scanDirectoryAndCssCaps(),
  ...collectCycles(),
  eslint: collectEslintCaps(),
};

let output = measured;
if (!initMode && existsSync(baselineFile)) {
  const existing = {
    ...emptyArchitectureBaseline(),
    ...JSON.parse(readFileSync(baselineFile, 'utf8')),
  };
  const measuredMain = new Set(measured.legacyMainPaths);
  const measuredRuntime = new Set(measured.runtimeCycles);
  const measuredType = new Set(measured.typeCycles);
  output = {
    legacyMainPaths: existing.legacyMainPaths.filter((p) => measuredMain.has(p)),
    directoryMaxFiles: tightenRecord(existing.directoryMaxFiles, measured.directoryMaxFiles),
    cssModuleMaxLines: tightenRecord(existing.cssModuleMaxLines, measured.cssModuleMaxLines),
    runtimeCycles: existing.runtimeCycles.filter((c) => measuredRuntime.has(c)),
    typeCycles: existing.typeCycles.filter((c) => measuredType.has(c)),
    eslint: tightenEslint(existing.eslint, measured.eslint),
  };
}

writeFileSync(baselineFile, JSON.stringify(output, null, 2) + '\n', 'utf8');
console.log(
  `${initMode ? '已初始化' : '已收紧'}架构棘轮基线：legacyMain=${output.legacyMainPaths.length}, dirs=${Object.keys(output.directoryMaxFiles).length}, css=${Object.keys(output.cssModuleMaxLines).length}, runtimeCycles=${output.runtimeCycles.length}, typeCycles=${output.typeCycles.length}, eslintFiles=${Object.keys(output.eslint).length}`,
);
