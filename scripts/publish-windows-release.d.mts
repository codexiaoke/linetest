export declare const DEFAULT_SOURCE_REPO: string;
export declare const DEFAULT_RELEASE_REPO: string;
export declare const DEFAULT_WORKFLOW_FILE: string;
export declare const DEFAULT_ARTIFACT_NAME: string;

export interface PublishWindowsOptions {
  readonly tag: string;
  readonly version: string;
  readonly runId: string | undefined;
  readonly dryRun: boolean;
  readonly sourceRepo: string;
  readonly releaseRepo: string;
  readonly workflow: string;
  readonly artifactName: string;
}

export interface GhCommand {
  readonly file: 'gh';
  readonly args: readonly string[];
}

export declare function parseTagVersion(tag: string): string;
export declare function parsePublishArgs(argv: readonly string[]): PublishWindowsOptions;
export declare function selectSuccessfulRunId(
  runs: readonly Record<string, unknown>[],
  tag: string,
): string;
export declare function validateWindowsReleaseAssets(
  fileNames: readonly string[],
  tag: string,
): string[];
export declare function buildRunListCommand(options: PublishWindowsOptions): GhCommand;
export declare function buildRunDownloadCommand(
  options: PublishWindowsOptions,
  runId: string | number,
  targetDir: string,
): GhCommand;
export declare function buildReleaseViewCommand(options: PublishWindowsOptions): GhCommand;
export declare function buildReleasePublishCommand(
  options: PublishWindowsOptions,
  assetPaths: readonly string[],
  releaseExists: boolean,
): GhCommand;
export declare function formatCommand(command: GhCommand): string;
