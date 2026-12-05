import { IdSchema, VideoToolSchemas } from '@linetest/contracts';
import type { z } from 'zod';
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

interface Registration {
  enabled: boolean;
  tools: AgentToolDefinition[];
  plugin: LinetestPlugin;
}

/** 注册成功即保留工具名，直到卸载才可复用；停用后旧工具引用也不能发起新请求。 */
export class PluginRegistry {
  readonly #plugins = new Map<string, Registration>();

  #get(id: string): Registration {
    const registration = this.#plugins.get(id);
    if (!registration) throw new Error(`插件未注册 ${id}`);
    return registration;
  }

  /** 默认立即启用。插件 ID、工具名和内置工具名发生冲突时整项注册失败。 */
  register(plugin: LinetestPlugin, enabled = true): void {
    const id = IdSchema.parse(plugin.id);
    if (this.#plugins.has(id)) throw new Error(`插件重名 ${id}`);
    const names = new Set(Object.keys(VideoToolSchemas));
    for (const entry of this.#plugins.values())
      for (const tool of entry.tools) names.add(tool.name);
    const registration: Registration = { plugin, enabled, tools: [] };
    for (const tool of plugin.tools) {
      const name = IdSchema.parse(tool.name);
      if (names.has(name)) throw new Error(`工具重名 ${name}`);
      names.add(name);
      registration.tools.push(this.#bind(id, registration, tool));
    }
    this.#plugins.set(id, registration);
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
  /** 先撤下并释放名称，再等待插件清理；后续注册同名插件不会复活旧工具引用。 */
  async uninstall(id: string): Promise<void> {
    const registration = this.#get(id);
    this.#plugins.delete(id);
    await registration.plugin.dispose?.();
  }
  /** 返回当前启用的工具定义快照，顺序与注册、声明顺序一致。 */
  listAgentTools(): readonly AgentToolDefinition[] {
    return [...this.#plugins.values()]
      .filter((entry) => entry.enabled)
      .flatMap((entry) => entry.tools);
  }
}
