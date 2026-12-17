import { lstatSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { extname } from 'node:path';
import { types } from 'node:util';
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

/** 沙箱异常不一定是宿主 Error。只读自有数据属性，避免在超时保护外执行用户的 getter 或代理。 */
function sceneErrorMessage(error: unknown): string {
  if (typeof error !== 'function' && (typeof error !== 'object' || error === null))
    return String(error);
  if (!types.isProxy(error)) {
    const message: unknown = Object.getOwnPropertyDescriptor(error, 'message')?.value;
    if (typeof message === 'string') return message;
  }
  return '自定义画面模块执行失败';
}

function runSceneScript(
  source: string,
  context: vm.Context,
  phase: 'compile' | 'evaluate',
): unknown {
  try {
    return vm.runInContext(source, context, {
      timeout: phase === 'compile' ? 500 : 1000,
      displayErrors: false,
    });
  } catch (error) {
    const message = sceneErrorMessage(error);
    const missingFrameVariable =
      /\b(?:ctx|ctx2d|timeSec|progress|localFrame|totalFrames|THREE)\s+is not defined\b/;
    const hint =
      phase === 'evaluate' && missingFrameVariable.test(message)
        ? '（请勿在模块顶层直接绘图或读取帧变量；须将绘制逻辑放入 export function renderFrame(ctx, state) 函数体内，canvas2d 通过 ctx.ctx2d 绘图，帧时间读取 ctx.timeSec 或 ctx.progress）'
        : '';
    throw new Error(message + hint, { cause: error });
  }
}

/** 主进程在带超时保护的独立 V8 上下文内求值自定义画面，防止死循环阻塞宿主，不限制原生数据结构。 */
function installNodeVmCustomSceneFactory(): void {
  setCustomSceneFactory((params, values, body) => {
    const sandbox = Object.create(null) as Record<string, unknown>;
    const context = vm.createContext(sandbox, {
      codeGeneration: { strings: false, wasm: false },
    });
    const compiled = runSceneScript(
      `(function(${params.join(',')}){\n${body}\n})`,
      context,
      'compile',
    );
    return () => {
      sandbox['__ltInvoke'] = compiled;
      sandbox['__ltArgs'] = values;
      try {
        return runSceneScript('__ltInvoke(...__ltArgs)', context, 'evaluate');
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

/** 在 TS 把裸标签解析成类型断言之前给出可直接改写的模块示例。 */
function rejectRawMarkup(raw: string, runtime: CustomSceneRuntime): void {
  const source = raw.trimStart().replace(/^(?:(?:\/\/.*|\/\*[\s\S]*?\*\/)\s*)+/u, '');
  if (!source.startsWith('<')) return;
  if (runtime === 'svg' || /^<svg\b/i.test(source)) {
    throw new Error(
      'write_scene 的 code 须为 JS/TS 模块而非裸 SVG 标签，请定义 export function renderFrame(ctx) { return `<rect width="${ctx.width}" height="${ctx.height}" fill="${ctx.theme.background}"/>`; }',
    );
  }
  throw new Error(
    'write_scene 的 code 须为 JS/TS 模块而非裸 HTML 文档，请定义 export function renderFrame(ctx) { return { html: `<div class="stage">...</div>`, css: `.stage{width:100%;height:100%}` }; }（按 ctx.timeSec 或 ctx.progress 计算每帧状态，禁止访问 document/window）',
  );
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
  rejectRawMarkup(raw, runtime);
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
