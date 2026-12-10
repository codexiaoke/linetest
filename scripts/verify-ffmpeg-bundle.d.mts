export declare const DEFAULT_FFMPEG_BUNDLE_DIR: string;

export interface VerifyFfmpegBundleOptions {
  readonly bundleDir?: string;
  readonly platform?: NodeJS.Platform;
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
export declare function findDisallowedDependencies(deps: readonly string[]): string[];
export declare function verifyFfmpegBundle(
  options?: VerifyFfmpegBundleOptions,
): VerifyFfmpegBundleResult;
