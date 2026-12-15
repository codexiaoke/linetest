import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative, sep } from 'node:path';
import { URL } from 'node:url';

import { generateBuiltinCatalog } from './builtin-provider-catalog.mjs';

const allowed = new Set(['MIT', 'Apache-2.0', 'BSD-3-Clause', 'ISC', '0BSD', 'BlueOak-1.0.0']);
const piName = '@earendil-works/pi-coding-agent';
const licenseFile =
  /^(?:licen[cs]es?|copying|notices?|third[_ -]party[_ -](?:notices?|licen[cs]es?))(?:[._-]|$)/i;

// 仅登记这个已核对的二进制及其双许可选择。其余 npm 包与 vendored 声明均通过下方严格校验。
const mbedTls = {
  name: 'Mbed TLS',
  version: '4.0.0',
  owner: 'quickjs-wasi@3.6.2',
  binary: 'extensions/crypto/crypto.so',
  sha256: 'fa26b6fafda251c3b1442dcc4c876b3ac73689639519f4ddfc2c410ebdb5b7c2',
  expression: 'Apache-2.0 OR GPL-2.0-or-later',
  selected: 'Apache-2.0',
  source:
    'https://github.com/vercel-labs/quickjs-wasi/tree/5a7a0eeda87c99542f8cf3095b6d61ecfa755977/extensions/crypto/mbedtls',
};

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

// 从真实安装树收集生产依赖；不带开发依赖，未安装的平台可选依赖也不进入安装包。
function collectPackages(entry) {
  const packages = new Map();
  function visit(source) {
    const dir = realpathSync(source);
    if (packages.has(dir)) return dir;
    const manifest = join(dir, 'package.json');
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    if (!allowed.has(pkg.license))
      throw new Error('随包许可未经批准：' + pkg.name + ' ' + pkg.license);
    const deps = new Map();
    packages.set(dir, { pkg, deps });
    const req = createRequire(manifest);
    for (const name of Object.keys({
      ...pkg.dependencies,
      ...pkg.optionalDependencies,
      ...pkg.peerDependencies,
    })) {
      const dependency = req.resolve
        .paths(name)
        ?.map((path) => join(path, name))
        .find((path) => existsSync(join(path, 'package.json')));
      if (dependency) deps.set(name, visit(dependency));
      else if (!pkg.optionalDependencies?.[name] && !pkg.peerDependenciesMeta?.[name]?.optional)
        throw new Error('缺少随包依赖：' + pkg.name + ' → ' + name);
    }
    return dir;
  }
  visit(entry);
  return packages;
}

function fallbackRootLicense(dir, pkg, packages) {
  if (pkg.name.startsWith('@earendil-works/pi-') && pkg.version === '1.9.0') return piLicense;
  if (pkg.name === 'data-uri-to-buffer') {
    const license = readFileSync(join(dir, 'README.md'), 'utf8')
      .split('(The MIT License)')[1]
      ?.split('[rfc]:')[0];
    if (!license?.includes('Permission is hereby granted')) {
      throw new Error('缺少 data-uri-to-buffer 的 MIT 正文');
    }
    return license.replaceAll('&lt;', '<').replaceAll('&gt;', '>').trim();
  }
  if (
    (pkg.name === 'proxy-agent-negotiate' && pkg.license === 'MIT') ||
    (pkg.name.startsWith('@aws-sdk/') && pkg.license === 'Apache-2.0')
  ) {
    // 部分 npm 发布物省略了同一上游仓库的许可，复用随树发布的原文及署名。
    const sibling = pkg.name === 'proxy-agent-negotiate' ? 'agent-base' : '@aws-sdk/core';
    const source = [...packages].find(([, { pkg: other }]) => other.name === sibling)?.[0];
    if (!source) throw new Error('缺少同源许可：' + sibling);
    return readFileSync(join(source, 'LICENSE'), 'utf8');
  }
  throw new Error('缺少随包许可证正文：' + pkg.name);
}

function appendQuickjsNotices(dir, pkg, texts) {
  if (pkg.name !== 'quickjs-wasi') return;
  const binary = readFileSync(join(dir, mbedTls.binary));
  if (
    pkg.name + '@' + pkg.version !== mbedTls.owner ||
    createHash('sha256').update(binary).digest('hex') !== mbedTls.sha256
  ) {
    throw new Error('quickjs-wasi 或 crypto.so 已变更，请重新核对内嵌组件许可');
  }
  texts.push(
    readFileSync(
      new URL('./builtin-agent-licenses/quickjs-wasi-3.6.2.txt', import.meta.url),
      'utf8',
    ),
    readFileSync(
      new URL('./builtin-agent-licenses/mbedtls-4.0.0.Apache-2.0.txt', import.meta.url),
      'utf8',
    ),
  );
}

function notices(dir, pkg, packages) {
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
  const hasRootLicense = files.some(
    (path) => dirname(path) === dir && /^(?:licen[cs]e|copying)(?:[._-]|$)/i.test(basename(path)),
  );
  if (!hasRootLicense) texts.unshift(fallbackRootLicense(dir, pkg, packages));
  appendQuickjsNotices(dir, pkg, texts);
  if (
    texts.some((text) =>
      /GNU (?:AFFERO |LESSER |LIBRARY )?GENERAL PUBLIC LICENSE|\b(?:LGPL|AGPL|GPL)(?:v?\d|\b)/i.test(
        text,
      ),
    )
  ) {
    throw new Error('随包许可声明含受限许可：' + pkg.name);
  }
  if (pkg.name === 'quickjs-wasi') {
    // 原文检查完成后才插入这条精确的双许可署名。其他声明出现 GPL 选项仍会中止构建。
    texts.splice(
      -1,
      0,
      [
        mbedTls.name + ' ' + mbedTls.version + ' — ' + mbedTls.owner + ' 内嵌的 ' + mbedTls.binary,
        'Copyright The Mbed TLS Contributors',
        mbedTls.source,
        '本发行版选用 ' + mbedTls.selected + '（上游为 ' + mbedTls.expression + '）',
      ].join('\n'),
    );
  }
  return pkg.name + '@' + pkg.version + ' (' + pkg.license + ')\n\n' + texts.join('\n\n');
}

/** 生成普通目录（含 WASM、Worker、动态加载资源），跨平台运行无需还原 pnpm 符号链接。 */
export async function bundleBuiltinAgent(desktopDir, outDir) {
  const entry = realpathSync(join(desktopDir, 'node_modules', piName));
  const packages = collectPackages(entry);
  const declarations = [...packages].map(([dir, { pkg }]) => notices(dir, pkg, packages)).sort();
  const topLevel = new Map();
  for (const [dir, { pkg }] of packages) if (!topLevel.has(pkg.name)) topLevel.set(pkg.name, dir);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const copied = new Map();
  function install(dir, dest) {
    if (copied.has(dest)) return;
    copied.set(dest, dir);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(dir, dest, {
      recursive: true,
      dereference: true,
      filter: (path) => basename(path) !== 'node_modules' && !path.endsWith('.map'),
    });
    const { deps } = packages.get(dir);
    for (const [name, dependency] of deps) {
      // 同名多版本按 Node 的最近祖先规则覆盖，校验阶段再从每个实际调用方核对解析结果。
      if (topLevel.get(name) !== dependency) install(dependency, join(dest, 'node_modules', name));
    }
  }
  for (const [name, dir] of topLevel) install(dir, join(outDir, 'node_modules', name));
  for (const [dest, dir] of copied) {
    const req = createRequire(join(dest, 'package.json'));
    for (const [name, expected] of packages.get(dir).deps) {
      const resolved = req.resolve
        .paths(name)
        ?.map((path) => join(path, name))
        .find((path) => copied.has(path));
      if (copied.get(resolved) !== expected)
        throw new Error('随包模块解析不一致：' + packages.get(dir).pkg.name + ' → ' + name);
    }
  }
  cpSync(
    join(desktopDir, 'src/main/agent/builtin/builtin-director-redaction.ts'),
    join(outDir, 'protect-history.ts'),
  );
  writeFileSync(
    join(outDir, 'THIRD_PARTY_NOTICES.txt'),
    declarations.join('\n\n' + '='.repeat(72) + '\n\n') + '\n',
  );
  cpSync(
    new URL('./builtin-connection-probe.mjs', import.meta.url),
    join(outDir, 'connection-probe.mjs'),
  );
  writeFileSync(
    join(outDir, 'provider-catalog.json'),
    JSON.stringify(await generateBuiltinCatalog(outDir)),
  );
  console.log('内置导演已打包并核对 ' + packages.size + ' 项生产依赖许可（含 Pi）');
}
