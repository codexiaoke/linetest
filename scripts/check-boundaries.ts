import { readFileSync, readdirSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

interface WorkspacePackage {
  name: string;
  directory: string;
  entryPoints: Set<string>;
  dependencies: Set<string>;
}

function loadPackages(root: string): WorkspacePackage[] {
  return ['packages', 'apps'].flatMap((group) =>
    readdirSync(join(root, group), { withFileTypes: true })
      .filter((dir) => dir.isDirectory())
      .map((dir) => {
        const directory = join(root, group, dir.name);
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
      }),
  );
}
const ignored = new Set([
  '.git',
  'node_modules',
  'out',
  'dist',
  'coverage',
  '.vite',
  'test-results',
]);
function* sourceFiles(directory: string): Generator<string> {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory() && !ignored.has(entry.name)) yield* sourceFiles(path);
    if (entry.isFile() && /\.[cm]?tsx?$/.test(entry.name)) yield path;
  }
}

function isWithin(directory: string, file: string): boolean {
  const path = relative(directory, file);
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}
// 测试同样检查包间方向，仅额外放行测试运行器；渲染进程和离屏页共用浏览器边界。
function importViolation(
  file: string,
  specifier: string,
  packages: WorkspacePackage[],
): string | undefined {
  const owner = packages.find((pkg) => isWithin(pkg.directory, file));
  const desktop = packages.find((pkg) => pkg.name === '@linetest/desktop');
  const inBrowser =
    desktop &&
    ['renderer', 'offscreen'].some((area) => isWithin(join(desktop.directory, 'src', area), file));
  if (specifier.startsWith('.') || isAbsolute(specifier) || specifier.startsWith('file:')) {
    const destination = specifier.startsWith('file:')
      ? fileURLToPath(specifier)
      : resolve(dirname(file), specifier);
    if (destination.split(sep).includes('node_modules')) return '访问依赖必须通过包名和公开入口';
    const target = packages.find((pkg) => isWithin(pkg.directory, destination));
    if (owner !== target) return '跨包必须通过公开 exports';
    if (
      desktop &&
      inBrowser &&
      ['main', 'preload', 'acp-bridge'].some((area) =>
        isWithin(join(desktop.directory, 'src', area), destination),
      )
    )
      return '渲染进程不能访问宿主文件';
    return;
  }
  const packageName = specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/');
  const target = packages.find((pkg) => pkg.name === packageName);
  if (target || specifier.startsWith('@linetest/')) {
    const subpath = '.' + specifier.slice(packageName.length);
    if (!target?.entryPoints.has(subpath)) return '内部包未公开此入口';
    if (inBrowser && !['@linetest/contracts', '@linetest/scene-runtime'].includes(packageName))
      return '渲染进程只能使用契约与画面运行时';
    if (
      owner &&
      owner.name !== '@linetest/desktop' &&
      (owner.name === '@linetest/contracts' || packageName !== '@linetest/contracts')
    )
      return '内部包依赖方向违规';
    return;
  }
  if (!owner) return;
  const system =
    isBuiltin(specifier) || specifier.startsWith('node:') || packageName === 'electron';
  if (system && (inBrowser || owner.name !== '@linetest/desktop')) return '该层不能访问系统模块';
  if (owner.name === '@linetest/desktop') return;
  if (packageName === 'vitest' && /\.test\.[cm]?tsx?$/.test(file)) return;
  if (owner.name === '@linetest/core' || !owner.dependencies.has(packageName))
    return '未列入本层依赖白名单';
}

function importSpecifier(node: ts.Node): ts.Node | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
    return node.argument.literal;
  if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
  )
    return node.arguments[0];
}

/** 从工作区根目录扫描实际语法树，报告文件、行与违规模块；不会执行被检查的代码。 */
export function checkBoundaries(root: string): string[] {
  const packages = loadPackages(root);
  const violations: string[] = [];
  for (const file of sourceFiles(root)) {
    const source = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    function visit(node: ts.Node) {
      const argument = importSpecifier(node);
      if (argument && ts.isStringLiteralLike(argument)) {
        const reason = importViolation(file, argument.text, packages);
        if (reason) {
          const { line } = source.getLineAndCharacterOfPosition(argument.getStart(source));
          violations.push(
            relative(root, file) + ':' + (line + 1) + ' ' + argument.text + ' — ' + reason,
          );
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return violations;
}

// 从命令行直接运行时以仓库为根，单测导入本模块时只处理它自己创建的临时目录。
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const violations = checkBoundaries(fileURLToPath(new URL('../', import.meta.url)));
  if (violations.length) {
    console.error(violations.join('\n'));
    process.exitCode = 1;
  } else console.log('包边界检查通过');
}
