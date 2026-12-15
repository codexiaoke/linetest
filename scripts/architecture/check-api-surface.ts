import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { resolveLocalModule } from './import-scanner.ts';

export interface ApiSurfaceSnapshot {
  readonly schemaVersion: 1;
  readonly package: string;
  readonly values: readonly string[];
  readonly types: readonly string[];
}

interface ExportBag {
  values: Set<string>;
  types: Set<string>;
}

function recordDeclarationExport(stmt: ts.Statement, bag: ExportBag): void {
  const hasExport = ts.canHaveModifiers(stmt)
    ? ts.getModifiers(stmt)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    : false;
  if (!hasExport) return;
  if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
    bag.types.add(stmt.name.text);
    return;
  }
  if (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isEnumDeclaration(stmt)) {
    if (stmt.name) bag.values.add(stmt.name.text);
    return;
  }
  if (ts.isVariableStatement(stmt)) {
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name)) bag.values.add(decl.name.text);
    }
  }
}

function collectExportDeclaration(
  stmt: ts.ExportDeclaration,
  file: string,
  visited: Set<string>,
  bag: ExportBag,
): void {
  if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
    for (const spec of stmt.exportClause.elements) {
      const isType = stmt.isTypeOnly || spec.isTypeOnly;
      (isType ? bag.types : bag.values).add(spec.name.text);
    }
    return;
  }
  if (!stmt.moduleSpecifier || !ts.isStringLiteral(stmt.moduleSpecifier)) return;
  const spec = stmt.moduleSpecifier.text;
  if (!spec.startsWith('.')) return;
  const next = resolveLocalModule(resolve(dirname(file), spec));
  if (next) collectModuleExports(next, visited, bag);
}

function collectModuleExports(file: string, visited: Set<string>, bag: ExportBag): void {
  if (visited.has(file) || !existsSync(file)) return;
  visited.add(file);
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  for (const stmt of sf.statements) {
    if (ts.isExportDeclaration(stmt)) {
      collectExportDeclaration(stmt, file, visited, bag);
      continue;
    }
    recordDeclarationExport(stmt, bag);
  }
}

/** 从 TypeScript 入口提取公开导出的值符号与类型符号（供 API 变更守卫比对）。 */
export function extractApiSurface(entryFile: string, packageName: string): ApiSurfaceSnapshot {
  const bag: ExportBag = { values: new Set(), types: new Set() };
  collectModuleExports(resolve(entryFile), new Set(), bag);
  return {
    schemaVersion: 1,
    package: packageName,
    values: [...bag.values].sort(),
    types: [...bag.types].sort(),
  };
}

function diffSets(
  expected: readonly string[],
  actual: readonly string[],
  kindLabel: string,
): string[] {
  const expSet = new Set(expected);
  const actSet = new Set(actual);
  const diffs: string[] = [];
  for (const name of expected) {
    if (!actSet.has(name)) {
      diffs.push(`破坏性变更：移除了公开${kindLabel}导出 ${name}`);
    }
  }
  for (const name of actual) {
    if (!expSet.has(name)) {
      diffs.push(`未登记的新增公开${kindLabel}导出 ${name}（请确认后更新 api-surface.json）`);
    }
  }
  return diffs;
}

/** 校验 `@linetest/plugin-sdk` 公开导出面是否与提交的快照一致，防止意外破坏第三方扩展契约。 */
export function checkPluginSdkApiSurface(
  root: string,
  options: { requireSnapshot?: boolean } = {},
): string[] {
  const entry = join(root, 'packages/plugin-sdk/src/index.ts');
  const snapshotPath = join(root, 'packages/plugin-sdk/api-surface.json');
  if (!existsSync(entry)) return [];
  if (!existsSync(snapshotPath)) {
    return options.requireSnapshot
      ? ['packages/plugin-sdk/api-surface.json:1 — 缺少公开 API 契约快照，请运行更新命令生成']
      : [];
  }
  const expected = JSON.parse(readFileSync(snapshotPath, 'utf8')) as ApiSurfaceSnapshot;
  const actual = extractApiSurface(entry, expected.package);
  const diffs = [
    ...diffSets(expected.values, actual.values, '值'),
    ...diffSets(expected.types, actual.types, '类型'),
  ];
  return diffs.map((msg) => `packages/plugin-sdk/src/index.ts:1 — ${msg}`);
}

/** 显式刷新 `@linetest/plugin-sdk` 公开 API 快照文件。 */
export function writePluginSdkApiSurface(root: string): ApiSurfaceSnapshot {
  const entry = join(root, 'packages/plugin-sdk/src/index.ts');
  const snapshotPath = join(root, 'packages/plugin-sdk/api-surface.json');
  const snapshot = extractApiSurface(entry, '@linetest/plugin-sdk');
  writeFileSync(snapshotPath, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
  return snapshot;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  if (process.argv.includes('--update')) {
    const snap = writePluginSdkApiSurface(root);
    console.log(
      `已更新 @linetest/plugin-sdk API 快照：values=${snap.values.length}, types=${snap.types.length}`,
    );
  } else {
    const violations = checkPluginSdkApiSurface(root);
    if (violations.length) {
      console.error(violations.join('\n'));
      process.exitCode = 1;
    } else {
      console.log('@linetest/plugin-sdk 公开 API 契约快照校验通过');
    }
  }
}
