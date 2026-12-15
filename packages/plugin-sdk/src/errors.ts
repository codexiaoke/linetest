/** 插件运行时与装配期标准错误码，供宿主分类展示并避免透出第三方敏感细节。 */
export type PluginErrorCode =
  | 'AUTH_FAILED'
  | 'RATE_LIMITED'
  | 'INVALID_CONFIG'
  | 'CANCELLED'
  | 'UNSUPPORTED'
  | 'MANIFEST_INVALID'
  | 'API_INCOMPATIBLE'
  | 'ACTIVATION_FAILED';

export interface PluginErrorOptions {
  readonly pluginId?: string | undefined;
  readonly retryable?: boolean | undefined;
  readonly cause?: unknown;
}

/** 面向外部扩展作者的受控错误基类；宿主按错误码决定重试、提示或脱敏策略。 */
export class PluginError extends Error {
  readonly code: PluginErrorCode;
  readonly pluginId?: string | undefined;
  readonly retryable: boolean;

  constructor(code: PluginErrorCode, message: string, options: PluginErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'PluginError';
    this.code = code;
    this.pluginId = options.pluginId;
    this.retryable = options.retryable ?? code === 'RATE_LIMITED';
  }
}

/** 类型守卫：判断未知异常是否为 SDK 标准 PluginError。 */
export function isPluginError(value: unknown): value is PluginError {
  return value instanceof PluginError;
}
