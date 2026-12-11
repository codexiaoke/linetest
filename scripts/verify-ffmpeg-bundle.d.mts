export declare const DEFAULT_FFMPEG_BUNDLE_DIR: string;

export declare function resolveDefaultFfmpegBundleDir(
  platform?: NodeJS.Platform | string,
  arch?: string,
): string;

export interface VerifyFfmpegBundleOptions {
  readonly bundleDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly skipVersionCheck?: boolean;
  readonly readVersionBanner?: (binaryPath: string, binary: 'ffmpeg' | 'ffprobe') => string;
  readonly listDynamicDeps?: (binaryPath: string, binary: 'ffmpeg' | 'ffprobe') => string[];
  readonly warn?: (message: string) => void;
}

export interface VerifyFfmpegBundleResult {
  readonly status: 'ok' | 'missing' | 'failed';
  readonly bundleDir: string;
  readonly warnings: readonly string[];
  readonly errors: readonly string[];
}

export declare function verifyBundledLicenseBanner(
  versionText: string,
  binary: 'ffmpeg' | 'ffprobe',
): void;
export declare function parseOtoolDependencies(output: string): string[];
export declare function readOtoolDependencies(binaryPath: string): string[];
export declare function parsePeImportDlls(bytes: Uint8Array): string[];
export declare function readPeImportDlls(binaryPath: string): string[];
export declare function isAllowedWindowsSystemDll(dllName: string): boolean;
export declare function findDisallowedWindowsDependencies(deps: readonly string[]): string[];
export declare function findDisallowedDependencies(
  deps: readonly string[],
  platform?: NodeJS.Platform,
): string[];
export declare function verifyFfmpegBundle(
  options?: VerifyFfmpegBundleOptions,
): VerifyFfmpegBundleResult;
