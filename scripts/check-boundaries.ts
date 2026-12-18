import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadArchitectureBaseline } from './architecture/baseline.ts';
import { checkPluginSdkApiSurface } from './architecture/check-api-surface.ts';
import {
  checkBaselinePathsExist,
  checkCssModuleSizes,
  checkCycleViolations,
  checkDirectoryDensity,
  mainImportViolation,
  mainPlacementViolation,
  type ImportEdge,
} from './architecture/checks.ts';
import {
  collectTsImports,
  cssImportSpecifiers,
  resolveLocalModule,
  type ImportOccurrence,
} from './architecture/import-scanner.ts';

interface WorkspacePackage {
  name: string;
  directory: string;
  entryPoints: Set<string>;
  dependencies: Set<string>;
}

interface WorkspaceContext {
  root: string;
  packages: WorkspacePackage[];
  desktop: WorkspacePackage | undefined;
}

const DESKTOP_AREAS = new Set(['main', 'preload', 'acp-bridge', 'renderer', 'offscreen']);
const RENDERER_LAYERS = new Set(['app', 'pages', 'features', 'shared']);
const IGNORED_DIRS = new Set([
  '.git',
  '.build',
  'node_modules',
  'out',
  'dist',
  'coverage',
  '.vite',
  'test-results',
  'vendor',
  'website',
  'native',
]);

function loadPackages(root: string): WorkspacePackage[] {
  return ['packages', 'apps'].flatMap((group) => {
    const groupDir = join(root, group);
    if (!existsSync(groupDir)) return [];
    return readdirSync(groupDir, { withFileTypes: true })
      .filter((dir) => dir.isDirectory() && existsSync(join(groupDir, dir.name, 'package.json')))
      .map((dir) => {
        const directory = join(groupDir, dir.name);
        const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as {
          name: string;
          exports?: Record<string, unknown>;
          dependencies?: Record<string, string>;
        };
        return {
          name: manifest.name,
          directory,
          entryPoints: new Set(Object.keys(manifest.exports ?? {})),
          dependencies: new Set(Object.keys(manifest.dependencies ?? {})),
        };
      });
  });
}

function* sourceFiles(directory: string): Generator<string> {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(path);
    else if (entry.isFile() && (/\.[cm]?[jt]sx?$/.test(entry.name) || entry.name.endsWith('.css')))
      yield path;
  }
}

function isWithin(directory: string, file: string): boolean {
  const rel = relative(directory, file);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

function isTestPath(rel: string): boolean {
  const posix = rel.split(sep).join('/');
  return (
    /(?:^|\/)__tests__\//.test(posix) ||
    /(?:^|\/)tests\//.test(posix) ||
    /\.test\.[cm]?tsx?$/.test(posix)
  );
}

function isBrowserFile(desktop: WorkspacePackage | undefined, file: string): boolean {
  if (!desktop) return false;
  return (
    isWithin(join(desktop.directory, 'src/renderer'), file) ||
    isWithin(join(desktop.directory, 'src/offscreen'), file)
  );
}

function placementViolation(
  desktopSrc: string,
  file: string,
  legacyMainSet: ReadonlySet<string>,
): string | undefined {
  if (!isWithin(desktopSrc, file)) return;
  const relParts = relative(desktopSrc, file).split(sep);
  const [area, layer, ...inside] = relParts;
  if (!area || !DESKTOP_AREAS.has(area) || !layer) return '桌面源码必须归属对应进程目录';
  if (area === 'main') return mainPlacementViolation(relParts.slice(1).join('/'), legacyMainSet);
  if (area !== 'renderer') return;
  if (layer === 'index.ts' && !inside.length) return;
  if (!RENDERER_LAYERS.has(layer) || !inside.length) return '渲染层根目录仅允许 index.ts 入口';
  if ((layer === 'pages' || layer === 'features') && inside.length < 2) {
    return '页面和功能源码必须归属具体领域';
  }
}

function isPublicEntryPath(inside: readonly string[]): boolean {
  return (
    inside.length === 0 ||
    (inside.length === 1 && /^index(?:\.(?:tsx?|js))?$/.test(inside[0] ?? ''))
  );
}

function isAllowedRendererEdge(
  from: { layer: string | undefined; domain: string | undefined },
  to: { layer: string | undefined; domain: string | undefined; publicEntry: boolean },
): boolean {
  if (to.layer === 'shared') return true;
  if (from.layer === 'index.ts') return to.layer === 'app';
  if (from.layer === 'app') return to.layer === 'app' || (to.layer === 'pages' && to.publicEntry);
  if (from.layer === 'pages' && to.layer === 'features') return to.publicEntry;
  return (
    (from.layer === 'pages' || from.layer === 'features') &&
    from.layer === to.layer &&
    from.domain === to.domain
  );
}

function rendererImportViolation(root: string, file: string, target: string): string | undefined {
  if (!isWithin(root, target)) return '渲染层不能引用目录外的本地文件';
  const [layer, domain] = relative(root, file).split(sep);
  const [toLayer, toDomain, ...inside] = relative(root, target).split(sep);
  const publicEntry = Boolean(toDomain) && isPublicEntryPath(inside);
  if (!isAllowedRendererEdge({ layer, domain }, { layer: toLayer, domain: toDomain, publicEntry }))
    return '渲染层依赖方向或领域公开入口违规';
}

function relativeImportViolation(
  file: string,
  destination: string,
  owner: WorkspacePackage | undefined,
  ctx: WorkspaceContext,
): string | undefined {
  if (destination.split(sep).includes('node_modules')) return '访问依赖必须通过包名和公开入口';
  const target = ctx.packages.find((pkg) => isWithin(pkg.directory, destination));
  if (owner !== target) return '跨包必须通过公开 exports';
  const { desktop } = ctx;
  if (!desktop) return;
  const inHost = ['main', 'preload', 'acp-bridge'].some((area) =>
    isWithin(join(desktop.directory, 'src', area), destination),
  );
  if (isBrowserFile(desktop, file) && inHost) return '渲染进程不能访问宿主文件';
  const rendererRoot = join(desktop.directory, 'src/renderer');
  if (isWithin(rendererRoot, file)) return rendererImportViolation(rendererRoot, file, destination);
  const mainRoot = join(desktop.directory, 'src/main');
  if (
    isWithin(mainRoot, file) &&
    isWithin(mainRoot, destination) &&
    !isTestPath(relative(mainRoot, file))
  ) {
    return mainImportViolation(relative(mainRoot, file), relative(mainRoot, destination));
  }
}

function internalPackageViolation(
  specifier: string,
  packageName: string,
  owner: WorkspacePackage | undefined,
  ctx: WorkspaceContext,
): string | undefined {
  const target = ctx.packages.find((pkg) => pkg.name === packageName);
  const subpath = '.' + specifier.slice(packageName.length);
  if (!target?.entryPoints.has(subpath)) return '内部包未公开此入口';
  if (
    owner &&
    owner.name !== '@linetest/desktop' &&
    (owner.name === '@linetest/contracts' || packageName !== '@linetest/contracts')
  )
    return '内部包依赖方向违规';
}

function externalPackageViolation(
  file: string,
  specifier: string,
  owner: WorkspacePackage,
  ctx: WorkspaceContext,
): string | undefined {
  const packageName = specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/');
  const system =
    isBuiltin(specifier) || specifier.startsWith('node:') || packageName === 'electron';
  if (system && (isBrowserFile(ctx.desktop, file) || owner.name !== '@linetest/desktop'))
    return '该层不能访问系统模块';
  if (owner.name === '@linetest/desktop') return;
  if (packageName === 'vitest' && /\.test\.[cm]?tsx?$/.test(file)) return;
  if (owner.name === '@linetest/core' || !owner.dependencies.has(packageName))
    return '未列入本层依赖白名单';
}

function packageImportViolation(
  file: string,
  specifier: string,
  owner: WorkspacePackage | undefined,
  ctx: WorkspaceContext,
): string | undefined {
  const packageName = specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/');
  const target = ctx.packages.find((pkg) => pkg.name === packageName);
  if (target || specifier.startsWith('@linetest/')) {
    const baseViolation = internalPackageViolation(specifier, packageName, owner, ctx);
    if (baseViolation) return baseViolation;
    if (
      isBrowserFile(ctx.desktop, file) &&
      !['@linetest/contracts', '@linetest/scene-runtime'].includes(packageName)
    )
      return '渲染进程只能使用契约与画面运行时';
    return;
  }
  if (!owner) return;
  return externalPackageViolation(file, specifier, owner, ctx);
}

function recordCycleEdge(
  root: string,
  edge: { file: string; destination: string; isTypeOnly: boolean },
  edges: ImportEdge[],
): void {
  const resolved = resolveLocalModule(edge.destination);
  if (!resolved || !isWithin(root, resolved)) return;
  if (isTestPath(relative(root, resolved))) return;
  edges.push({
    from: relative(root, edge.file).split(sep).join('/'),
    to: relative(root, resolved).split(sep).join('/'),
    isTypeOnly: edge.isTypeOnly,
  });
}

function checkFileImports(
  ctx: WorkspaceContext,
  file: string,
  occurrences: readonly ImportOccurrence[],
  edges: ImportEdge[],
): string[] {
  const owner = ctx.packages.find((pkg) => isWithin(pkg.directory, file));
  const violations: string[] = [];
  const trackCycles = !file.endsWith('.css') && !isTestPath(relative(ctx.root, file));
  for (const { specifier, line, isTypeOnly } of occurrences) {
    const isLocal =
      specifier.startsWith('.') || isAbsolute(specifier) || specifier.startsWith('file:');
    let reason: string | undefined;
    if (isLocal) {
      const cleanSpecifier = specifier.split(/[?#]/, 1)[0] ?? specifier;
      const destination = cleanSpecifier.startsWith('file:')
        ? fileURLToPath(cleanSpecifier)
        : resolve(dirname(file), cleanSpecifier);
      reason = relativeImportViolation(file, destination, owner, ctx);
      if (trackCycles) recordCycleEdge(ctx.root, { file, destination, isTypeOnly }, edges);
    } else {
      reason = packageImportViolation(file, specifier, owner, ctx);
    }
    if (reason)
      violations.push(
        `${relative(ctx.root, file).split(sep).join('/')}:${line} ${specifier} — ${reason}`,
      );
  }
  return violations;
}

/** 扫描工作区全部源码的包边界、主进程五层依赖、循环依赖、目录密度与样式体量。 */
export function checkBoundaries(root: string): string[] {
  const packages = loadPackages(root);
  const desktop = packages.find((pkg) => pkg.name === '@linetest/desktop');
  const ctx: WorkspaceContext = { root, packages, desktop };
  const baseline = loadArchitectureBaseline(root);
  const legacyMainSet = new Set(baseline.legacyMainPaths);
  const files = [...sourceFiles(root)];
  const violations: string[] = [];
  const edges: ImportEdge[] = [];
  for (const file of files) {
    if (desktop) {
      const reason = placementViolation(join(desktop.directory, 'src'), file, legacyMainSet);
      if (reason) violations.push(relative(root, file).split(sep).join('/') + ':1 — ' + reason);
    }
    if (file.endsWith('.css')) {
      if (desktop && isWithin(join(desktop.directory, 'src/renderer'), file)) {
        const imports = cssImportSpecifiers(readFileSync(file, 'utf8'));
        violations.push(...checkFileImports(ctx, file, imports, edges));
      }
      continue;
    }
    if (/\.[cm]?tsx?$/.test(file)) {
      violations.push(...checkFileImports(ctx, file, collectTsImports(file), edges));
    }
  }
  violations.push(
    ...checkCycleViolations(edges, baseline),
    ...checkDirectoryDensity(root, files, baseline),
    ...checkCssModuleSizes(root, files, baseline),
    ...checkBaselinePathsExist(root, baseline),
    ...checkPluginSdkApiSurface(root),
  );
  return violations;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const violations = checkBoundaries(fileURLToPath(new URL('../', import.meta.url)));
  if (violations.length) {
    console.error(violations.join('\n'));
    process.exitCode = 1;
  } else console.log('包边界与架构门禁检查通过');
}
