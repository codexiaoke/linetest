export declare const ALLOWED_TYPES: readonly string[];
export declare const RECOMMENDED_SCOPES: readonly string[];

export interface CommitValidationOptions {
  readonly mode?: 'commit' | 'pr-title';
}

export interface ParsedCommitHeader {
  readonly type: string;
  readonly scope: string | undefined;
  readonly breaking: boolean;
  readonly subject: string;
}

export interface CommitValidationResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly skipped?: boolean;
  readonly header?: string;
  readonly parsed?: ParsedCommitHeader;
}

export declare function stripGitCommitNoise(raw: string): string;
export declare function validateCommitMessage(
  raw: string,
  options?: CommitValidationOptions,
): CommitValidationResult;
export declare function formatValidationFailure(
  result: CommitValidationResult,
  mode?: 'commit' | 'pr-title',
): string;
