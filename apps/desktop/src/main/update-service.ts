import {
  AppUpdateStateSchema,
  SafeHttpsUrlSchema,
  type AppUpdateSource,
  type AppUpdateState,
  type DesktopUpdatePrefs,
} from '@linetest/contracts';
import { z } from 'zod';
import { parseMacUpdateManifest } from './update-manifest.js';

const CHECK_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const GITHUB_ASSET_ORIGINS = new Set([
  'https://objects.githubusercontent.com',
  'https://release-assets.githubusercontent.com',
]);
const SEMVER =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\dA-Za-z-]+(?:\.[\dA-Za-z-]+)*))?(?:\+[\dA-Za-z-]+(?:\.[\dA-Za-z-]+)*)?$/u;
const NUMERIC = /^\d+$/u;

function parseVersion(value: string) {
  const match = SEMVER.exec(value);
  if (!match || match[0] !== value) return undefined;
  const prerelease = match[4]?.split('.') ?? [];
  if (prerelease.some((part) => /^0\d+$/u.test(part))) return undefined;
  return { value: value.replace(/^v/u, ''), core: match.slice(1, 4), prerelease };
}

type Version = NonNullable<ReturnType<typeof parseVersion>>;

function compareIdentifiers(a: string, b: string) {
  if (a === b) return 0;
  const aNumeric = NUMERIC.test(a);
  const bNumeric = NUMERIC.test(b);
  if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
  // 合法数字标识符没有前导零，按位数和字典序比较可避免 JavaScript 整数精度丢失。
  if (aNumeric && a.length !== b.length) return a.length < b.length ? -1 : 1;
  return a < b ? -1 : 1;
}

function compareVersions(a: Version, b: Version): number {
  for (const [index, part] of a.core.entries()) {
    const order = compareIdentifiers(part, b.core[index] ?? '');
    if (order) return order;
  }
  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    return Math.sign(b.prerelease.length - a.prerelease.length);
  }
  for (const [index, part] of a.prerelease.entries()) {
    const other = b.prerelease[index];
    if (other === undefined) return 1;
    const order = compareIdentifiers(part, other);
    if (order) return order;
  }
  return Math.sign(a.prerelease.length - b.prerelease.length);
}

/** 按 SemVer 优先级返回 -1、0 或 1，允许 v 前缀并拒绝非法版本。 */
export function compareSemver(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) throw new Error('版本号格式无效');
  return compareVersions(left, right);
}

const GitHubReleasesSchema = z.array(
  z.object({
    tag_name: z.string(),
    draft: z.boolean(),
    prerelease: z.boolean(),
    published_at: z.string().nullish(),
    body: z.string().nullish(),
    html_url: z.string().optional(),
    assets: z.array(z.object({ name: z.string(), browser_download_url: z.string() })).default([]),
  }),
);

interface Release {
  version: Version;
  publishedAt?: string;
  releaseNotes?: string;
  downloadUrl?: string;
  releasePageUrl?: string;
}

class UpdateCheckError extends Error {}

function safeUrl(value: unknown): string | undefined {
  return SafeHttpsUrlSchema.safeParse(value).data;
}

function selectReleaseDownloadUrl(
  assets: readonly { readonly name: string; readonly browser_download_url: string }[],
  platform: NodeJS.Platform,
  trustedUrl: (value: unknown, allowAssetHost: boolean) => string | undefined,
): string | undefined {
  if (platform === 'darwin') {
    const diskImages = assets.filter(({ name }) => /\.dmg$/iu.test(name));
    const armImages = diskImages.filter(({ name }) => /arm64/iu.test(name));
    return [...armImages, ...diskImages]
      .map(({ browser_download_url }) => trustedUrl(browser_download_url, true))
      .find(Boolean);
  }
  if (platform === 'win32') {
    return assets
      .filter(({ name }) => /-win-x64\.exe$/iu.test(name))
      .map(({ browser_download_url }) => trustedUrl(browser_download_url, true))
      .find(Boolean);
  }
  return undefined;
}

function readGitHubRelease(
  body: string,
  channel: DesktopUpdatePrefs['channel'],
  repositoryPrefix: string,
  platform: NodeJS.Platform,
): Release {
  const trustedUrl = (value: unknown, allowAssetHost: boolean) => {
    const href = safeUrl(value);
    if (!href) return undefined;
    const { origin, pathname } = new URL(href);
    if (allowAssetHost && GITHUB_ASSET_ORIGINS.has(origin)) return href;
    if (
      origin === 'https://github.com' &&
      pathname.toLowerCase().startsWith(repositoryPrefix) &&
      pathname.length > repositoryPrefix.length &&
      !/%(?:2f|5c)/iu.test(pathname)
    ) {
      return href;
    }
    return undefined;
  };
  const parsed: unknown = JSON.parse(body);
  const releases = GitHubReleasesSchema.parse(parsed);
  let latest: Release | undefined;
  for (const release of releases) {
    const version = parseVersion(release.tag_name);
    if (!version || release.draft) continue;
    if (channel === 'stable' && (release.prerelease || version.prerelease.length)) continue;
    if (latest && compareVersions(version, latest.version) <= 0) continue;
    const releasePageUrl = trustedUrl(release.html_url, false);
    const downloadUrl =
      selectReleaseDownloadUrl(release.assets, platform, trustedUrl) ?? releasePageUrl;
    latest = {
      version,
      ...(release.published_at ? { publishedAt: release.published_at } : {}),
      ...(release.body ? { releaseNotes: release.body } : {}),
      ...(releasePageUrl ? { releasePageUrl } : {}),
      ...(downloadUrl ? { downloadUrl } : {}),
    };
  }
  if (!latest) throw new UpdateCheckError('未找到当前渠道的有效版本');
  return latest;
}

function resolveDownloadUrl(path: string, base: URL): string | undefined {
  if (/[\\\p{Cc}]/u.test(path) || path.startsWith('//') || path.trim() !== path) return undefined;
  if (/^[a-z][a-z\d+.-]*:/iu.test(path) && !safeUrl(path)) return undefined;
  const url = new URL(path, base);
  return url.origin === base.origin ? safeUrl(url.href) : undefined;
}

async function readResponse(response: Response): Promise<string> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new UpdateCheckError(`更新源请求失败（HTTP ${response.status}）`);
  }
  if (Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new UpdateCheckError('更新清单超过 2 MiB');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new UpdateCheckError('更新清单为空');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let body = '';
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      bytes += chunk.value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw new UpdateCheckError('更新清单超过 2 MiB');
      body += decoder.decode(chunk.value, { stream: true });
    }
    return body + decoder.decode();
  } catch (error) {
    // 超限或解码失败时主动释放底层连接，保留原始失败原因。
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

/** 当前版本必填，网络、时钟与目标平台可替换以便主进程和测试独立调用。 */
export interface UpdateServiceOptions {
  currentVersion: string;
  fetch?: typeof fetch;
  now?: () => Date;
  repository?: string;
  platform?: NodeJS.Platform;
}

interface ActiveCheck {
  channel: DesktopUpdatePrefs['channel'];
  feedUrl: string | null;
  signal?: AbortSignal | undefined;
  controller: AbortController;
  result: Promise<AppUpdateState>;
}

/** 只读取发布信息。当前发布方式由用户下载和安装更新。 */
export class UpdateService {
  private readonly currentVersion: Version;
  private readonly fetch: typeof fetch;
  private readonly now: () => Date;
  private readonly githubUrl: string;
  private readonly githubRepositoryPrefix: string;
  private readonly platform: NodeJS.Platform;
  private active: ActiveCheck | undefined;

  constructor(options: UpdateServiceOptions) {
    const currentVersion = parseVersion(options.currentVersion);
    if (!currentVersion) throw new Error('当前应用版本号格式无效');
    // 默认指向公开的发布专用仓库，源码仓库保持私有。
    const repository = options.repository ?? 'codexiaoke/linetest-releases';
    if (
      /\s/u.test(repository) ||
      !/^[\w-]+\/[\w.-]+$/u.test(repository) ||
      /\/\.{1,2}$/u.test(repository)
    ) {
      throw new Error('GitHub 仓库名称格式无效');
    }
    this.currentVersion = currentVersion;
    this.githubUrl = `https://api.github.com/repos/${repository}/releases?per_page=10`;
    this.githubRepositoryPrefix = `/${repository.toLowerCase()}/`;
    this.fetch = options.fetch ?? fetch;
    this.now = options.now ?? (() => new Date());
    this.platform = options.platform ?? process.platform;
  }

  /** 同源、同渠道且共用取消信号的并发检查共享结果，其他检查替换旧请求。 */
  checkForUpdates(prefs: DesktopUpdatePrefs, signal?: AbortSignal): Promise<AppUpdateState> {
    const { channel, feedUrl } = prefs;
    const active = this.active;
    if (active?.channel === channel && active.feedUrl === feedUrl && active.signal === signal) {
      return active.result;
    }
    active?.controller.abort();
    const controller = new AbortController();
    const timeout = AbortSignal.timeout(CHECK_TIMEOUT_MS);
    const combined = AbortSignal.any([controller.signal, timeout, ...(signal ? [signal] : [])]);
    const result = this.check(channel, feedUrl, combined).finally(() => {
      if (this.active?.controller === controller) this.active = undefined;
    });
    this.active = { channel, feedUrl, signal, controller, result };
    return result;
  }

  private async check(
    channel: DesktopUpdatePrefs['channel'],
    feedUrl: string | null,
    signal: AbortSignal,
  ): Promise<AppUpdateState> {
    const checkedAt = this.now().toISOString();
    const source: AppUpdateSource = feedUrl === null ? 'github' : 'generic';
    try {
      signal.throwIfAborted();
      const release =
        feedUrl === null
          ? await this.readGitHub(channel, signal)
          : await this.readGeneric(feedUrl, channel, signal);
      signal.throwIfAborted();
      const { version, downloadUrl, ...details } = release;
      // 通用源的稳定清单只有一份；遇到预发布时没有任何可用的稳定版候选。
      if (source === 'generic' && channel === 'stable' && version.prerelease.length) {
        return {
          status: 'up_to_date',
          checkedAt,
          source,
          latestVersion: this.currentVersion.value,
        };
      }
      if (!downloadUrl) throw new UpdateCheckError('未找到有效的 HTTPS 下载地址');
      const summary = { checkedAt, source, latestVersion: version.value };
      if (compareVersions(version, this.currentVersion) <= 0) {
        return AppUpdateStateSchema.parse({ status: 'up_to_date', ...summary });
      }
      return AppUpdateStateSchema.parse({
        status: 'available',
        ...summary,
        ...details,
        downloadUrl,
        canAutoInstall: false,
      });
    } catch (error) {
      let message = '无法读取更新源或更新清单格式无效';
      if (signal.aborted) {
        message = signal.reason?.name === 'TimeoutError' ? '检查更新超时' : '检查更新已取消';
      } else if (error instanceof UpdateCheckError) {
        message = error.message;
      }
      return AppUpdateStateSchema.parse({ status: 'error', checkedAt, message });
    }
  }

  private async readGitHub(channel: DesktopUpdatePrefs['channel'], signal: AbortSignal) {
    const response = await this.fetch(this.githubUrl, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `Linetest/${this.currentVersion.value}`,
      },
      redirect: 'error',
      signal,
    });
    return readGitHubRelease(
      await readResponse(response),
      channel,
      this.githubRepositoryPrefix,
      this.platform,
    );
  }

  private async readGeneric(
    feedUrl: string,
    channel: DesktopUpdatePrefs['channel'],
    signal: AbortSignal,
  ): Promise<Release> {
    if (!safeUrl(feedUrl)) throw new UpdateCheckError('请使用不含账号或密码的 HTTPS 更新源');
    const base = new URL(feedUrl);
    base.pathname = base.pathname.replace(/\/*$/u, '/');
    base.hash = '';
    const requestManifest = (name: string) => {
      signal.throwIfAborted();
      const url = new URL(name, base);
      url.search = base.search;
      return this.fetch(url.href, { redirect: 'error', signal });
    };
    const stableFile = this.platform === 'win32' ? 'latest.yml' : 'latest-mac.yml';
    const betaFile = this.platform === 'win32' ? 'beta.yml' : 'beta-mac.yml';
    let response = await requestManifest(channel === 'beta' ? betaFile : stableFile);
    if (channel === 'beta' && response.status === 404) {
      await response.body?.cancel();
      response = await requestManifest(stableFile);
    }
    const {
      version: rawVersion,
      paths,
      ...details
    } = parseMacUpdateManifest(await readResponse(response));
    const version = parseVersion(rawVersion);
    if (!version) throw new UpdateCheckError('更新清单的版本号无效');
    const downloadUrl = paths.map((path) => resolveDownloadUrl(path, base)).find(Boolean);
    return { version, ...details, ...(downloadUrl ? { downloadUrl } : {}) };
  }
}
