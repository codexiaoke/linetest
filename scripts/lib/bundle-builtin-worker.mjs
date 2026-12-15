import {
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { isBuiltin } from 'node:module';
import { basename, dirname, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import { generateBuiltinCatalog } from '../builtin-provider-catalog.mjs';

const cloudSdk = /^(?:@aws-sdk\/|@smithy\/|(?:google-auth-library|gaxios|gcp-metadata)(?:\/|$))/;
const excluded =
  /^(?:amazon-bedrock|bedrock-converse-stream|google-vertex|google-ai-ultra|azure|github-copilot|openai-codex|radius|cloudflare)(?:[-.]|$)/;
const external = (id) => isBuiltin(id) || id === 'electron';

function blockedExports(names) {
  const exports = names.map((name) => 'unavailable as ' + name);
  return (
    'function unavailable(){ throw new Error("内置导演仅支持单 Key 厂商"); } export { ' +
    exports.join(', ') +
    ' };'
  );
}

// 聚合入口会静态引入所有厂商和模型数据。仅从已获准的目录生成工厂列表，保留各自的懒加载协议实现。
async function providerModule(providers, piDir) {
  const imports = [];
  const calls = [];
  for (const { id, models } of providers) {
    const file = join(piDir, 'dist/providers', id + '.js');
    const module = await import(pathToFileURL(file).href);
    const name = Object.keys(module).find((key) => key.endsWith('Provider'));
    const provider = name && module[name]();
    const ids = new Set(provider?.getModels().map((model) => model.id));
    if (provider?.id !== id || models.some((model) => !ids.has(model.id)))
      throw new Error('厂商工厂与随包目录不一致：' + id);
    imports.push('import { ' + name + ' } from "./' + id + '.js";');
    calls.push(name + '()');
  }
  return (
    imports.join('\n') + '\nexport function builtinProviders(){ return [' + calls.join(',') + ']; }'
  );
}

function singleKeyProviders(source) {
  return {
    name: 'linetest-single-key',
    enforce: 'pre',
    resolveId(id, importer) {
      // Gemini 的 Web 入口支持显式 Key 与注入 fetch，无需 Vertex 的 GoogleAuth、元数据和 Node 代理链。
      if (id === '@google/genai') return this.resolve('@google/genai/web', importer);
      if (cloudSdk.test(id)) return '\0blocked-sdk:' + id;
      if (!importer?.includes('/pi-ai/dist/')) return;
      if (id.endsWith('/auth/oauth/load.js')) return '\0blocked-oauth';
      if (id.endsWith('/utils/provider-env.js')) return '\0scoped-env';
      if (excluded.test(basename(id))) return '\0blocked-sdk:' + id;
    },
    load(id) {
      if (id.endsWith('/pi-ai/dist/providers/all.js')) return source;
      // 上游聚合桶还会初始化 Azure 和 Bedrock，Pi 仅使用默认 OpenAI 客户端。
      if (id.endsWith('/openai/index.mjs'))
        return 'export { OpenAI as default } from "./client.mjs";';
      if (id.endsWith('/pi-ai/dist/env-api-keys.js')) {
        // Anthropic 只需要常量，去掉探测 Vertex 本地凭据所用的动态 import。
        return readFileSync(id, 'utf8')
          .split('\n')
          .filter((line) => line.startsWith('export const ANTHROPIC_'))
          .join('\n');
      }
      // Pi 的空 env 仍会回读 process.env。即使未提供某一字段，也只能使用本次请求的内存配置。
      if (id === '\0scoped-env')
        return 'export const getProviderEnvValue = (name, env) => env?.[name];';
      if (id === '\0blocked-oauth')
        return blockedExports([
          'loadAnthropicOAuth',
          'loadOpenAIChatGPTOAuth',
          'loadOpenRouterOAuth',
          'loadKimiCodingOAuth',
          'loadMetaOAuth',
          'loadXaiOAuth',
        ]);
      if (id.startsWith('\0blocked-sdk:'))
        return blockedExports([
          'default',
          'GoogleAuth',
          'buildCopilotDynamicHeaders',
          'hasCopilotVisionInput',
          'stream',
          'streamSimple',
          'classify',
        ]);
    },
  };
}

const allowed = new Set(['MIT', 'Apache-2.0', 'BSD-3-Clause', 'ISC', '0BSD', 'BlueOak-1.0.0']);
const licenseFile =
  /^(?:licen[cs]es?|copying|notices?|third[_ -]party[_ -](?:notices?|licen[cs]es?))(?:[._-]|$)/i;

// 固定版本的 Pi npm 包省略了仓库根 LICENSE。原文来源为 earendil-works/pi v1.9.0/LICENSE。
const piLicense = `MIT License

Copyright (c) 2026 Earendil Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

// 按最终 chunk 的真实模块路径归属核对，避免误计开发依赖和未使用的云 SDK。
function packageRoots(chunk) {
  const roots = new Set();
  for (const id of Object.keys(chunk.modules)) {
    const path = id.replaceAll('\\', '/');
    const marker = '/node_modules/';
    const index = path.lastIndexOf(marker);
    if (index < 0) continue;
    const parts = path.slice(index + marker.length).split('/');
    const name = parts.slice(0, parts[0].startsWith('@') ? 2 : 1).join('/');
    if (cloudSdk.test(name)) throw new Error('误打包云 SDK：' + name);
    roots.add(realpathSync(path.slice(0, index + marker.length) + name));
  }
  return [...roots];
}

function notice(dir, embedded) {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  if (!allowed.has(pkg.license))
    throw new Error('随包许可未经批准：' + pkg.name + ' ' + pkg.license);
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        (licenseFile.test(entry.name) ||
          relative(dir, entry.parentPath)
            .split(sep)
            .some((part) => licenseFile.test(part))),
    )
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  const texts = files.map((path) => readFileSync(path, 'utf8'));
  if (
    !files.some(
      (path) => dirname(path) === dir && /^(?:licen[cs]e|copying)(?:[._-]|$)/i.test(basename(path)),
    )
  ) {
    if (!pkg.name.startsWith('@earendil-works/pi-') || pkg.version !== '1.9.0')
      throw new Error('缺少随包许可证正文：' + pkg.name);
    texts.unshift(piLicense);
  }
  if (
    texts.some((text) =>
      /GNU (?:AFFERO |LESSER |LIBRARY )?GENERAL PUBLIC LICENSE|\b(?:LGPL|AGPL|GPL)(?:v?\d|\b)/i.test(
        text,
      ),
    )
  )
    throw new Error('随包许可声明含受限许可：' + pkg.name);
  // standardwebhooks 等上游包已将部分代码打进自身，需连同其许可清单中的包一起核对。
  for (const text of texts) {
    for (const [, name, license] of text.matchAll(/^(\S+@\d\S*) \(([^)\n]+)\)\r?$/gm)) {
      if (!allowed.has(license)) throw new Error('内嵌许可未经批准：' + name + ' ' + license);
      embedded.add(name);
    }
  }
  return pkg.name + '@' + pkg.version + ' (' + pkg.license + ')\n\n' + texts.join('\n\n');
}

/** 许可与外部引用全部核对后才落盘。开发态和安装包运行同一份独立 ESM，不能借用宿主 node_modules。 */
export async function bundleBuiltinWorker(desktopDir, outDir) {
  const catalog = await generateBuiltinCatalog(desktopDir);
  const piDir = join(desktopDir, 'node_modules/@earendil-works/pi-ai');
  const source = await providerModule(catalog.providers, piDir);
  const { output } = await build({
    root: desktopDir,
    configFile: false,
    logLevel: 'warn',
    plugins: [singleKeyProviders(source)],
    ssr: { noExternal: true, resolve: { conditions: ['development', 'node', 'import'] } },
    build: {
      ssr: join(desktopDir, 'src/main/agent/builtin/worker-entry.ts'),
      write: false,
      minify: true,
      target: 'node22',
      rolldownOptions: {
        external,
        output: { format: 'esm', entryFileNames: 'worker-entry.mjs', codeSplitting: false },
      },
    },
  });
  const [chunk] = output;
  if (
    output.length !== 1 ||
    chunk.type !== 'chunk' ||
    [...chunk.imports, ...chunk.dynamicImports].some((id) => !external(id))
  )
    throw new Error('内置导演 Worker 必须为仅引用 Node 内置模块与 electron 的单文件');
  const embedded = new Set();
  const declarations = packageRoots(chunk)
    .map((dir) => notice(dir, embedded))
    .sort();
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, chunk.fileName), chunk.code);
  writeFileSync(join(outDir, 'provider-catalog.json'), JSON.stringify(catalog));
  writeFileSync(
    join(outDir, 'THIRD_PARTY_NOTICES.txt'),
    declarations.join('\n\n' + '='.repeat(72) + '\n\n') + '\n',
  );
  const bytes = readdirSync(outDir).reduce(
    (size, name) => size + statSync(join(outDir, name)).size,
    0,
  );
  console.log(
    '内置导演 Worker ' +
      (bytes / 2 ** 20).toFixed(3) +
      ' MiB（' +
      bytes +
      ' 字节），已核对 ' +
      declarations.length +
      ' 个第三方包及 ' +
      embedded.size +
      ' 项内嵌包许可',
  );
}
