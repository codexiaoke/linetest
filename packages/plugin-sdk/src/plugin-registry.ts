import { IdSchema, VideoToolSchemas } from '@linetest/contracts';
import type { z } from 'zod';
import { PluginError } from './errors.js';
import type { PluginContext, PluginDisposable, PluginLogger, PluginModule } from './lifecycle.js';
import { SDK_API_VERSION, validatePluginManifest, type PluginManifest } from './manifest.js';
import type { LinetestPlugin, PluginTool } from './plugins.js';

/** 确认由宿主创建，调用方的取消信号原样传给插件。 */
export interface PluginInvocation {
  signal: AbortSignal;
  confirmed?: boolean;
}

/** 桥接工具同时携带输入输出 Schema；执行入口处理取消、确认及当前启用状态。 */
export interface AgentToolDefinition {
  readonly pluginId: string;
  readonly name: string;
  readonly description: string;
  readonly inputSchema: z.ZodType;
  readonly outputSchema: z.ZodType;
  readonly requiresConfirmation: boolean;
  invoke(input: unknown, context: PluginInvocation): Promise<unknown>;
}

/** 通过 `registerModule` 装配声明式插件模块时的宿主配置项。 */
export interface RegisterModuleOptions {
  readonly enabled?: boolean | undefined;
  readonly settings?: Readonly<Record<string, string | number | boolean>> | undefined;
  readonly logger?: PluginLogger | undefined;
  readonly signal?: AbortSignal | undefined;
}

interface Registration {
  enabled: boolean;
  tools: AgentToolDefinition[];
  plugin: LinetestPlugin;
  manifest?: PluginManifest | undefined;
  module?: PluginModule | undefined;
  disposables: PluginDisposable[];
}

interface PendingModule {
  readonly manifest: PluginManifest;
  readonly module: PluginModule;
  readonly options: RegisterModuleOptions;
}

const NOOP_LOGGER: PluginLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

function createPluginContext(
  manifest: PluginManifest,
  options: RegisterModuleOptions,
  disposables: PluginDisposable[],
): PluginContext {
  const settings = options.settings ?? {};
  const logger = options.logger ?? NOOP_LOGGER;
  const signal = options.signal ?? new AbortController().signal;
  return {
    pluginId: manifest.id,
    apiVersion: SDK_API_VERSION,
    signal,
    logger,
    getSetting: (key) => settings[key],
    registerDisposable: (disposable) => {
      disposables.push(disposable);
    },
  };
}

/** 注册成功即保留工具名，直到卸载才可复用；停用后旧工具引用也不能发起新请求。 */
export class PluginRegistry {
  readonly #plugins = new Map<string, Registration>();
  readonly #pendingModules = new Map<string, PendingModule>();

  #get(id: string): Registration {
    const registration = this.#plugins.get(id);
    if (!registration) throw new Error(`插件未注册 ${id}`);
    return registration;
  }

  #reservedToolNames(): Set<string> {
    const names = new Set(Object.keys(VideoToolSchemas));
    for (const entry of this.#plugins.values()) {
      for (const tool of entry.tools) names.add(tool.name);
    }
    return names;
  }

  #bindTools(id: string, registration: Registration): void {
    const names = this.#reservedToolNames();
    for (const tool of registration.plugin.tools) {
      const name = IdSchema.parse(tool.name);
      if (names.has(name)) throw new Error(`工具重名 ${name}`);
      names.add(name);
      registration.tools.push(this.#bind(id, registration, tool));
    }
  }

  /** 默认立即启用。插件 ID、工具名和内置工具名发生冲突时整项注册失败。 */
  register(plugin: LinetestPlugin, enabled = true, manifest?: PluginManifest): void {
    const id = IdSchema.parse(plugin.id);
    if (this.#plugins.has(id) || this.#pendingModules.has(id)) throw new Error(`插件重名 ${id}`);
    const checkedManifest = manifest ? validatePluginManifest(manifest) : undefined;
    if (checkedManifest && checkedManifest.id !== id) {
      throw new PluginError(
        'MANIFEST_INVALID',
        `插件清单 ID ${checkedManifest.id} 与实例 ${id} 不一致`,
        {
          pluginId: id,
        },
      );
    }
    const registration: Registration = {
      plugin,
      enabled,
      tools: [],
      manifest: checkedManifest,
      disposables: [],
    };
    this.#bindTools(id, registration);
    this.#plugins.set(id, registration);
  }

  /**
   * 登记声明式插件模块：校验清单与 SDK 版本兼容性。
   * 含 `onStartup` 事件时立即激活，否则保持延迟待激活态直至调用 `activateModule(id)`。
   */
  async registerModule(
    module: PluginModule,
    options: RegisterModuleOptions = {},
  ): Promise<PluginManifest> {
    const manifest = validatePluginManifest(module.manifest);
    if (this.#plugins.has(manifest.id) || this.#pendingModules.has(manifest.id)) {
      throw new Error(`插件重名 ${manifest.id}`);
    }
    this.#pendingModules.set(manifest.id, { manifest, module, options });
    if (manifest.activationEvents.includes('onStartup')) {
      await this.activateModule(manifest.id);
    }
    return manifest;
  }

  /** 激活已登记但尚未启动的插件模块，校验返回实例与清单槽位一致，失败时自动回收已登记资源。 */
  async activateModule(id: string): Promise<LinetestPlugin> {
    const active = this.#plugins.get(id);
    if (active) return active.plugin;
    const pending = this.#pendingModules.get(id);
    if (!pending) throw new Error(`插件未注册 ${id}`);
    const disposables: PluginDisposable[] = [];
    const context = createPluginContext(pending.manifest, pending.options, disposables);
    try {
      const plugin = await pending.module.activate(context);
      if (plugin.id !== pending.manifest.id) {
        throw new PluginError('MANIFEST_INVALID', `插件激活返回了不匹配的 ID：${plugin.id}`, {
          pluginId: pending.manifest.id,
        });
      }
      if (!pending.manifest.contributes.slots.includes(plugin.kind)) {
        throw new PluginError(
          'MANIFEST_INVALID',
          `插件 ${plugin.id} 返回的槽位 ${plugin.kind} 未在 contributes.slots 中声明`,
          { pluginId: plugin.id },
        );
      }
      const registration: Registration = {
        plugin,
        enabled: pending.options.enabled ?? true,
        tools: [],
        manifest: pending.manifest,
        module: pending.module,
        disposables,
      };
      this.#bindTools(plugin.id, registration);
      this.#pendingModules.delete(id);
      this.#plugins.set(plugin.id, registration);
      return plugin;
    } catch (error) {
      await this.#disposeAll(disposables);
      if (error instanceof PluginError) throw error;
      throw new PluginError('ACTIVATION_FAILED', `插件 ${id} 激活失败`, {
        pluginId: id,
        cause: error,
      });
    }
  }

  async #disposeAll(disposables: readonly PluginDisposable[]): Promise<void> {
    for (let i = disposables.length - 1; i >= 0; i -= 1) {
      await disposables[i]?.dispose();
    }
  }

  #bind(id: string, registration: Registration, tool: PluginTool): AgentToolDefinition {
    const requiresConfirmation =
      registration.plugin.kind === 'generative_media' || tool.requiresConfirmation === true;
    const { name, description, inputSchema, outputSchema } = tool;
    const execute = tool.execute.bind(tool);
    return Object.freeze({
      pluginId: id,
      name,
      description,
      inputSchema,
      outputSchema,
      requiresConfirmation,
      invoke: async (input: unknown, { signal, confirmed }: PluginInvocation) => {
        const checkActive = () => {
          signal.throwIfAborted();
          if (!registration.enabled || this.#plugins.get(id) !== registration)
            throw new Error('插件已停用或卸载');
        };
        checkActive();
        if (requiresConfirmation && confirmed !== true) throw new Error('调用工具需要创作者确认');
        const parsed = await inputSchema.parseAsync(input);
        checkActive();
        const result = await execute(parsed, signal);
        checkActive();
        const output = await outputSchema.parseAsync(result);
        // 异步校验期间宿主仍可取消、停用或以同名新实例替换插件。
        checkActive();
        return output;
      },
    });
  }

  /** 恢复该插件的所有工具。 */
  enable(id: string): void {
    this.#get(id).enabled = true;
  }
  /** 同步撤下工具，新调用立即失效。 */
  disable(id: string): void {
    this.#get(id).enabled = false;
  }
  /** 先撤下并释放名称，再逆序释放资源、调用插件 dispose 与模块 deactivate。 */
  async uninstall(id: string): Promise<void> {
    if (this.#pendingModules.delete(id)) return;
    const registration = this.#get(id);
    this.#plugins.delete(id);
    await this.#disposeAll(registration.disposables);
    await registration.plugin.dispose?.();
    await registration.module?.deactivate?.();
  }
  /** 返回全部已登记插件的清单快照（含尚未延迟激活的模块）。 */
  listManifests(): readonly PluginManifest[] {
    const result: PluginManifest[] = [];
    for (const entry of this.#plugins.values()) {
      if (entry.manifest) result.push(entry.manifest);
    }
    for (const pending of this.#pendingModules.values()) {
      result.push(pending.manifest);
    }
    return result;
  }
  /** 返回当前启用的工具定义快照，顺序与注册、声明顺序一致。 */
  listAgentTools(): readonly AgentToolDefinition[] {
    return [...this.#plugins.values()]
      .filter((entry) => entry.enabled)
      .flatMap((entry) => entry.tools);
  }
}
