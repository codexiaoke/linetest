import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';
import { bundleBuiltinWorker } from './lib/bundle-builtin-worker.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const desktopDir = join(root, 'apps', 'desktop');
const outputRoot = process.argv[2] ?? join(desktopDir, 'out');
const outDir = join(outputRoot, 'acp-adapters');
const desktopRequire = createRequire(join(desktopDir, 'package.json'));

/** 供打包后校验单文件适配器仅依赖 Node 内置模块，不引用外部 node_modules。 */
const NODE_BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((mod) => (mod.startsWith('node:') ? mod : `node:${mod}`)),
]);

function copyLicense(pkgDir, targetPath, fallbackText) {
  for (const name of ['LICENSE', 'LICENSE.md', 'LICENSE.txt']) {
    const candidate = join(pkgDir, name);
    if (existsSync(candidate)) {
      copyFileSync(candidate, targetPath);
      return;
    }
  }
  writeFileSync(targetPath, fallbackText, 'utf8');
}

function assertSelfContainedBundle(filePath) {
  const source = readFileSync(filePath, 'utf8');
  if (source.length < 1024) {
    throw new Error(`内置适配器产物异常过小：${filePath}`);
  }
  const bareImports = new Set();
  for (const match of source.matchAll(
    /(?:^|\n)\s*import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g,
  )) {
    const specifier = match[1];
    if (specifier && !NODE_BUILTINS.has(specifier)) bareImports.add(specifier);
  }
  if (bareImports.size > 0) {
    throw new Error(`内置适配器包含外部模块引用（${[...bareImports].join(', ')}）：${filePath}`);
  }
}

async function bundlePiAcp(piPkgDir, outFile) {
  const viteUrl = pathToFileURL(desktopRequire.resolve('vite')).href;
  const { build } = await import(viteUrl);
  const entry = join(piPkgDir, 'dist', 'index.js');
  await build({
    configFile: false,
    logLevel: 'silent',
    ssr: {
      noExternal: true,
      target: 'node',
    },
    build: {
      ssr: entry,
      outDir,
      emptyOutDir: false,
      minify: false,
      target: 'node22',
      rolldownOptions: {
        external: (id) => NODE_BUILTINS.has(id) || id.startsWith('node:'),
        output: {
          format: 'esm',
          entryFileNames: 'pi-acp.mjs',
          codeSplitting: false,
        },
      },
    },
  });
  chmodSync(outFile, 0o755);
  assertSelfContainedBundle(outFile);
}

async function main() {
  // 清理旧版本残留在本地 out/builtin-agent 的大体积目录，防止本地升级构建残留。
  rmSync(join(outputRoot, 'builtin-agent'), { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  // 1. Codex ACP：上游 dist/index.js 已为纯 Node 内置依赖的单文件 ESM 产物，仅复制 JS 与 Apache-2.0 许可。
  const codexPkgPath = desktopRequire.resolve('@agentclientprotocol/codex-acp/package.json');
  const codexPkgDir = dirname(codexPkgPath);
  const codexOut = join(outDir, 'codex-acp.mjs');
  copyFileSync(join(codexPkgDir, 'dist', 'index.js'), codexOut);
  chmodSync(codexOut, 0o755);
  assertSelfContainedBundle(codexOut);
  copyLicense(
    codexPkgDir,
    join(outDir, 'codex-acp.LICENSE.txt'),
    '@agentclientprotocol/codex-acp (Apache-2.0)\n',
  );

  // 2. Pi ACP：将 MIT 源码及其轻量 MIT/Apache-2.0 依赖打包为单文件 ESM，运行期零 node_modules 依赖。
  const piPkgPath = desktopRequire.resolve('pi-acp/package.json');
  const piPkgDir = dirname(piPkgPath);
  const piOut = join(outDir, 'pi-acp.mjs');
  await bundlePiAcp(piPkgDir, piOut);
  copyLicense(piPkgDir, join(outDir, 'pi-acp.LICENSE.txt'), 'pi-acp (MIT)\n');
  await bundleBuiltinWorker(desktopDir, join(outputRoot, 'builtin-worker'));

  console.log(`已生成内置 ACP 适配器：${outDir}`);
}

await main();
