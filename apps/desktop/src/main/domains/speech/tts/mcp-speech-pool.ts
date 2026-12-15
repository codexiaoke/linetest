import { McpSpeechClient, type McpSpeechConfig } from './mcp-speech-client.js';

interface Connection {
  client: McpSpeechClient;
  active: number;
  timer?: ReturnType<typeof setTimeout>;
}

/** 只有进程和工具的身份决定复用范围。参数可能包含凭据，键只留在主进程内存。 */
function connectionKey({ command, args, toolName, purpose }: McpSpeechConfig) {
  return JSON.stringify([command, args, toolName, purpose]);
}

/** 每个宿主独立持有连接，空闲时间从最后一条排队或在途请求完成时开始计算。 */
export class McpSpeechPool {
  private readonly connections = new Map<string, Connection>();

  constructor(private readonly idleTimeoutMs = 600_000) {}

  /** 箭头函数可直接注入网关，逐句参数不写回共享客户端。 */
  readonly synthesize = (text: string, config: McpSpeechConfig, signal?: AbortSignal) =>
    this.use(config, (client) => client.synthesize(text, signal, config));

  /** 状态查询可冷启动服务，但不会触发合成或加载模型。 */
  voiceStatus(config: McpSpeechConfig, signal?: AbortSignal) {
    return this.use(config, (client) => client.voiceStatus(signal));
  }

  /** 仅卸载已有连接的模型，保留进程供下次使用。返回是否至少释放了一个模型。 */
  async unload(config?: McpSpeechConfig, signal?: AbortSignal): Promise<boolean> {
    const key = config && connectionKey(config);
    const results = await Promise.all(
      [...this.connections].map(([id, entry]) => {
        if ((key && key !== id) || !entry.client.connected) return false;
        return this.run(id, entry, (client) => client.unloadModel(signal));
      }),
    );
    return results.some(Boolean);
  }

  /** 关闭宿主或更换配置时立即中止在途请求，旧请求的清理不能影响新连接。 */
  disposeAll() {
    for (const entry of this.connections.values()) {
      clearTimeout(entry.timer);
      entry.client.dispose();
    }
    this.connections.clear();
  }

  private use<T>(config: McpSpeechConfig, action: (client: McpSpeechClient) => Promise<T>) {
    const key = connectionKey(config);
    let entry = this.connections.get(key);
    if (!entry) {
      const { command, args, toolName, purpose } = config;
      const client = new McpSpeechClient({
        command,
        args: [...args],
        toolName,
        ...(purpose && { purpose }),
      });
      entry = { client, active: 0 };
      this.connections.set(key, entry);
    }
    return this.run(key, entry, action);
  }

  private async run<T>(
    key: string,
    entry: Connection,
    action: (client: McpSpeechClient) => Promise<T>,
  ) {
    clearTimeout(entry.timer);
    delete entry.timer;
    entry.active++;
    try {
      return await action(entry.client);
    } finally {
      entry.active--;
      if (entry.active === 0 && this.connections.get(key) === entry) {
        const timer = setTimeout(() => {
          void this.retire(key, entry, timer);
        }, this.idleTimeoutMs);
        timer.unref?.();
        entry.timer = timer;
      }
    }
  }

  private async retire(key: string, entry: Connection, timer: ReturnType<typeof setTimeout>) {
    if (entry.client.connected) await entry.client.unloadModel(AbortSignal.timeout(5_000));
    // 卸载期间新请求会接管原连接并排在卸载之后，不能再终止该子进程。
    if (entry.timer !== timer || this.connections.get(key) !== entry) return;
    this.connections.delete(key);
    entry.client.dispose();
  }
}
