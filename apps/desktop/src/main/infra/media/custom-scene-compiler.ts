import { lstatSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { extname } from 'node:path';
import vm from 'node:vm';
import {
  PublishedScenePathSchema,
  StagingScenePathSchema,
  type CustomSceneRuntime,
} from '@linetest/contracts';
import {
  compileCustomSceneModule,
  setCustomSceneFactory,
  validateCustomSceneCode,
} from '@linetest/scene-runtime';
import { workPath } from '../acp-policy.js';

const VM_HARDEN_SCRIPT = `"use strict";
for (const fn of [Function, async () => {}, function* () {}, async function* () {}]) {
  const proto = fn === Function ? Function.prototype : Object.getPrototypeOf(fn);
  Object.defineProperty(proto, 'constructor', { value: undefined, configurable: false, writable: false });
}
for (const key of [
  'ArrayBuffer','SharedArrayBuffer','DataView','Int8Array','Uint8Array','Uint8ClampedArray',
  'Int16Array','Uint16Array','Int32Array','Uint32Array','Float16Array','Float64Array',
  'BigInt64Array','BigUint64Array','Atomics','WebAssembly','Reflect','Proxy'
]) {
  if (key in globalThis) {
    Object.defineProperty(globalThis, key, { value: undefined, configurable: false, writable: false });
  }
}`;

/** 主进程始终在禁字符串代码生成的新 V8 上下文内求值自定义画面，阻断 Function 构造器逃逸与死循环。 */
function installNodeVmCustomSceneFactory(): void {
  setCustomSceneFactory((params, values, body) => {
    const sandbox = Object.create(null) as Record<string, unknown>;
    const context = vm.createContext(sandbox, {
      codeGeneration: { strings: false, wasm: false },
    });
    vm.runInContext(VM_HARDEN_SCRIPT, context, { timeout: 500 });
    const compiled = vm.runInContext(`(function(${params.join(',')}){\n${body}\n})`, context, {
      timeout: 500,
    });
    return () => {
      sandbox['__ltInvoke'] = compiled;
      sandbox['__ltArgs'] = values;
      try {
        return vm.runInContext('__ltInvoke(...__ltArgs)', context, { timeout: 1000 });
      } finally {
        delete sandbox['__ltInvoke'];
        delete sandbox['__ltArgs'];
      }
    };
  });
}

installNodeVmCustomSceneFactory();

/** 校验自定义画面路径只位于作品 `scenes/` 或 `scenes/.staging/`，拒绝越界与软链接。 */
export function validateCustomScenePath(path: string): string {
  const pub = PublishedScenePathSchema.safeParse(path);
  if (pub.success) return pub.data;
  const staged = StagingScenePathSchema.safeParse(path);
  if (staged.success) return staged.data;
  throw new Error('自定义画面路径不合法：' + path);
}

/**
 * 将作品内的自定义画面源文件（`.ts` / `.tsx` / `.js` / `.mjs`）转译为无类型纯 JS，
 * 并按目标运行时（svg / html / canvas2d / three）通过静态安全门禁与沙箱编译验证。
 */
export function transpileCustomSceneSource(
  raw: string,
  path: string,
  runtime: CustomSceneRuntime = 'svg',
): string {
  const ext = extname(path).toLowerCase();
  if (ext === '.tsx' || ext === '.jsx') {
    // 禁止未转译的 React JSX 外部依赖；纯 SVG 模板串或 Canvas/Three.js 代码仍可按 TS 剥离。
    if (/return\s*\(?\s*<[A-Za-z]/.test(raw)) {
      throw new Error(
        '自定义画面暂不支持 JSX 语法，请使用 SVG 模板串、Canvas 2D 或 Three.js 协议：' + path,
      );
    }
  }
  const stripped =
    ext === '.ts' || ext === '.tsx' ? stripTypeScriptTypes(raw, { mode: 'transform' }) : raw;
  validateCustomSceneCode(stripped);
  // 预编译一次，确保缺少入口函数或语法错误在加载/预检阶段即刻暴露。
  compileCustomSceneModule(stripped, runtime);
  return stripped;
}

/** 从作品目录读取自定义画面原始源码文本（保留注释与类型标注），拒绝软链接越界与缺失文件。 */
export function loadRawCustomScene(directory: string, relativePath: string): string {
  const normalized = validateCustomScenePath(relativePath);
  const full = workPath(directory, normalized);
  const stat = lstatSync(full, { throwIfNoEntry: false });
  if (!stat || !stat.isFile() || stat.isSymbolicLink())
    throw new Error('自定义画面文件不存在或不是独立普通文件：' + normalized);
  return readFileSync(full, 'utf8');
}

/** 从作品目录读取并编译单个自定义画面文件，拒绝软链接越界与缺失文件。 */
export function loadCompiledCustomScene(
  directory: string,
  relativePath: string,
  runtime: CustomSceneRuntime = 'svg',
): string {
  const normalized = validateCustomScenePath(relativePath);
  const raw = loadRawCustomScene(directory, normalized);
  return transpileCustomSceneSource(raw, normalized, runtime);
}
