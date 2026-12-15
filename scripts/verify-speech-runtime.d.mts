/** 许可检查依赖的符号、库名及 Mach-O 搜索路径，单测可注入合成结果。 */
export interface SpeechRuntimeInspection {
  readonly deps: readonly string[];
  readonly symbols?: string;
  readonly rpaths?: readonly string[];
}

export interface VerifySpeechRuntimeBundleOptions {
  readonly bundleDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly inspectBinary?: (path: string, platform: NodeJS.Platform) => SpeechRuntimeInspection;
  readonly readVersionBanner?: (path: string) => string;
  readonly warn?: (message: string) => void;
}

/** 只有未随包的 missing 可放行。已存在但损坏的运行库必须停止打包。 */
export interface VerifySpeechRuntimeBundleResult {
  readonly status: 'ok' | 'missing' | 'failed';
  readonly bundleDir: string;
  readonly warnings: readonly string[];
  readonly errors: readonly string[];
}

export declare function resolveDefaultSpeechRuntimeDir(
  platform?: NodeJS.Platform,
  arch?: string,
): string;
export declare function findForbiddenLicenseSymbols(text: string): string[];
export declare function findDisallowedSpeechDependencies(
  deps: readonly string[],
  platform: NodeJS.Platform,
  bundled: readonly string[],
): string[];
export declare function verifySpeechWorkerVersion(output: string): void;
export declare function verifySpeechRuntimeBundle(
  options?: VerifySpeechRuntimeBundleOptions,
): VerifySpeechRuntimeBundleResult;
export declare function beforePack(context: { electronPlatformName: NodeJS.Platform }): void;
