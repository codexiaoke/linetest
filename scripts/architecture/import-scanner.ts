import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

export interface ImportOccurrence {
  specifier: string;
  line: number;
  isTypeOnly: boolean;
}

/** 将相对路径解析为磁盘上实际存在的源码文件（支持 .js -> .ts/.tsx 与目录 index）。 */
export function resolveLocalModule(destination: string): string | undefined {
  const stripped = destination.replace(/\.(?:[cm]?js)$/, '');
  const candidates = [
    destination,
    stripped + '.ts',
    stripped + '.tsx',
    stripped + '.mts',
    stripped + '.js',
    stripped + '.mjs',
    join(stripped, 'index.ts'),
    join(stripped, 'index.tsx'),
    join(stripped, 'index.js'),
  ];
  return candidates.find((candidate) => existsSync(candidate));
}

function isTypeOnlyImportDecl(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  const bindings = clause.namedBindings;
  return Boolean(
    !clause.name &&
    bindings &&
    ts.isNamedImports(bindings) &&
    bindings.elements.length > 0 &&
    bindings.elements.every((el) => el.isTypeOnly),
  );
}

function isTypeOnlyStatement(node: ts.Node): boolean {
  if (ts.isImportTypeNode(node)) return true;
  if (ts.isImportDeclaration(node)) return isTypeOnlyImportDecl(node);
  if (!ts.isExportDeclaration(node)) return false;
  if (node.isTypeOnly) return true;
  const clause = node.exportClause;
  return Boolean(
    clause &&
    ts.isNamedExports(clause) &&
    clause.elements.length > 0 &&
    clause.elements.every((el) => el.isTypeOnly),
  );
}

function extractSpecifierNode(node: ts.Node): ts.Node | undefined {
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

/** 扫描 TS/TSX 语法树中所有静态与动态导入，标注所在行号与是否为纯类型导入。 */
export function collectTsImports(file: string): ImportOccurrence[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const found: ImportOccurrence[] = [];
  function visit(node: ts.Node): void {
    const argument = extractSpecifierNode(node);
    if (argument && ts.isStringLiteralLike(argument)) {
      const { line } = source.getLineAndCharacterOfPosition(argument.getStart(source));
      found.push({
        specifier: argument.text,
        line: line + 1,
        isTypeOnly: isTypeOnlyStatement(node),
      });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return found;
}

/** 扫描 CSS 中 `@import`、`composes ... from` 与 `@value ... from` 引用。 */
export function cssImportSpecifiers(source: string): ImportOccurrence[] {
  const tokens =
    /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^\s;)]+))|(?:composes\s*:|@value\s+)[^;{}]*?\sfrom\s+(?:"([^"]+)"|'([^']+)')/gi;
  return Array.from(source.matchAll(tokens)).flatMap((match) => {
    const path = match.slice(1).find((value) => value !== undefined);
    if (!path) return [];
    const line = source.slice(0, match.index).split('\n').length;
    return [{ specifier: path, line, isTypeOnly: false }];
  });
}
