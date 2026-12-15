import { validatePluginManifest, type PluginManifest } from './manifest.js';
import type { LinetestPlugin } from './plugins.js';

/** 插件在激活期间登记的可释放资源句柄，卸载时由宿主按逆序自动回收。 */
export interface PluginDisposable {
  dispose(): void | Promise<void>;
}

/** 受控日志接口：宿主负责脱敏与落盘，插件不得直接写入宿主文件系统。 */
export interface PluginLogger {
  info(message: string, details?: Readonly<Record<string, unknown>>): void;
  warn(message: string, details?: Readonly<Record<string, unknown>>): void;
  error(message: string, details?: Readonly<Record<string, unknown>>): void;
}

/**
 * 宿主注入给插件 `activate` 的最小安全上下文。
 * 严格隔离 Electron、DOM、Node fs 与 SQLite 句柄，仅暴露只读配置、取消信号、日志与资源回收注册。
 */
export interface PluginContext {
  readonly pluginId: string;
  readonly apiVersion: string;
  readonly signal: AbortSignal;
  readonly logger: PluginLogger;
  getSetting(key: string): string | number | boolean | undefined;
  registerDisposable(disposable: PluginDisposable): void;
}

/** 面向外部开发者的标准插件模块入口：静态清单 + 受控激活/停用生命周期。 */
export interface PluginModule {
  readonly manifest: PluginManifest;
  activate(context: PluginContext): LinetestPlugin | Promise<LinetestPlugin>;
  deactivate?(): void | Promise<void>;
}

/** 声明式定义插件模块并在加载阶段立即校验清单与 SDK 版本兼容性。 */
export function definePluginModule(module: PluginModule): PluginModule {
  const manifest = validatePluginManifest(module.manifest);
  return { ...module, manifest };
}
