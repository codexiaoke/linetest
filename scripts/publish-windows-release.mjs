#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_SOURCE_REPO = 'codexiaoke/linetest';
export const DEFAULT_RELEASE_REPO = 'codexiaoke/linetest';
export const DEFAULT_WORKFLOW_FILE = 'release.yml';
export const DEFAULT_ARTIFACT_NAME = 'linetest-win-x64';

const TAG_PATTERN =
  /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\dA-Za-z-]+(?:\.[\dA-Za-z-]+)*))?$/u;
const RUN_ID_PATTERN = /^\d+$/u;
const REPO_PATTERN = /^[\w-]+\/[\w.-]+$/u;

/** 校验发布标签格式（须以 v 开头并符合 SemVer）并返回去掉前缀 v 的版本号。 */
export function parseTagVersion(tag) {
  const match = TAG_PATTERN.exec(tag);
  if (!match) {
    throw new Error(`标签格式无效：${tag}（示例：v0.1.3 或 v0.1.3-beta.1）`);
  }
  return tag.slice(1);
}

const VALUE_FLAGS = {
  '--run-id': { key: 'runId', error: '--run-id 缺少运行编号' },
  '--source-repo': { key: 'sourceRepo', error: '--source-repo 缺少仓库名' },
  '--release-repo': { key: 'releaseRepo', error: '--release-repo 缺少仓库名' },
  '--workflow': { key: 'workflow', error: '--workflow 缺少工作流文件名' },
  '--artifact-name': { key: 'artifactName', error: '--artifact-name 缺少 artifact 名称' },
};

function applyPositionalArg(state, arg) {
  if (!state.tag) state.tag = arg;
  else if (!state.runId) state.runId = arg;
  else throw new Error(`多余的位置参数：${arg}`);
}

function validateParsedPublishArgs(state) {
  if (state.execute && state.explicitDryRun) {
    throw new Error('--yes 与 --dry-run 不能同时使用');
  }
  if (!state.tag) {
    throw new Error('请指定发布标签（例如：node scripts/publish-windows-release.mjs v0.1.3）');
  }
  const version = parseTagVersion(state.tag);
  if (state.runId !== undefined && !RUN_ID_PATTERN.test(state.runId)) {
    throw new Error(`run id 必须为纯数字：${state.runId}`);
  }
  if (!REPO_PATTERN.test(state.sourceRepo)) {
    throw new Error(`源码仓库格式无效：${state.sourceRepo}`);
  }
  if (!REPO_PATTERN.test(state.releaseRepo)) {
    throw new Error(`发布仓库格式无效：${state.releaseRepo}`);
  }
  return version;
}

/**
 * 解析本地发布脚本命令行参数。
 * - 默认 dry-run，仅在显式传入 `--yes` 时执行真实 gh 调用；
 * - 支持 `<tag> [runId]` 或 `<tag> --run-id <id>`。
 */
export function parsePublishArgs(argv) {
  const state = {
    tag: undefined,
    runId: undefined,
    execute: false,
    explicitDryRun: false,
    sourceRepo: DEFAULT_SOURCE_REPO,
    releaseRepo: DEFAULT_RELEASE_REPO,
    workflow: DEFAULT_WORKFLOW_FILE,
    artifactName: DEFAULT_ARTIFACT_NAME,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--yes') state.execute = true;
    else if (arg === '--dry-run') state.explicitDryRun = true;
    else if (arg === '-h' || arg === '--help') throw new Error('HELP');
    else if (Object.hasOwn(VALUE_FLAGS, arg)) {
      const value = argv[i + 1];
      if (!value) throw new Error(VALUE_FLAGS[arg].error);
      state[VALUE_FLAGS[arg].key] = value;
      i += 1;
    } else if (arg.startsWith('-')) throw new Error(`不支持的参数：${arg}`);
    else applyPositionalArg(state, arg);
  }

  const version = validateParsedPublishArgs(state);
  return {
    tag: state.tag,
    version,
    runId: state.runId,
    dryRun: !state.execute,
    sourceRepo: state.sourceRepo,
    releaseRepo: state.releaseRepo,
    workflow: state.workflow,
    artifactName: state.artifactName,
  };
}

/**
 * 从 `gh run list --json` 返回记录中挑选指定标签最近一次成功完成的运行 ID。
 */
export function selectSuccessfulRunId(runs, tag) {
  if (!Array.isArray(runs)) {
    throw new Error('gh run list 返回格式无效');
  }
  const matched = runs.filter(
    (run) =>
      run &&
      typeof run === 'object' &&
      run.headBranch === tag &&
      run.conclusion === 'success' &&
      (typeof run.databaseId === 'number' || typeof run.databaseId === 'string'),
  );
  if (matched.length === 0) {
    throw new Error(`未找到标签 ${tag} 对应成功完成的 Windows 打包工作流运行记录`);
  }
  matched.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
  return String(matched[0].databaseId);
}

/**
 * 校验下载目录中的 Windows 发布产物文件名：
 * - 必须同时包含与标签版本一致的 `Linetest-<version>-win-x64.exe` 与 `Linetest-<version>-win-x64.zip`；
 * - 发现版本不一致或其他 `.exe`/`.zip` 文件时直接拒绝，防止误传旧版本或非目标架构产物；
 * - 允许可选附带 `latest.yml`。
 */
export function validateWindowsReleaseAssets(fileNames, tag) {
  const version = parseTagVersion(tag);
  const expectedExe = `Linetest-${version}-win-x64.exe`;
  const expectedZip = `Linetest-${version}-win-x64.zip`;
  const allowed = new Set([expectedExe, expectedZip, 'latest.yml']);

  const unexpected = fileNames.filter((name) => !allowed.has(name));
  if (unexpected.length > 0) {
    throw new Error(`产物目录包含与标签 ${tag} 不匹配或未预期的文件：${unexpected.join(', ')}`);
  }

  const found = new Set(fileNames);
  const missing = [expectedExe, expectedZip].filter((name) => !found.has(name));
  if (missing.length > 0) {
    throw new Error(`缺少必需的 Windows 发布产物：${missing.join(', ')}`);
  }

  const ordered = [expectedExe, expectedZip];
  if (found.has('latest.yml')) ordered.push('latest.yml');
  return ordered;
}

/** 构造查询成功工作流运行的 `gh run list` 命令。 */
export function buildRunListCommand(options) {
  return {
    file: 'gh',
    args: [
      'run',
      'list',
      '--repo',
      options.sourceRepo,
      '--workflow',
      options.workflow,
      '--branch',
      options.tag,
      '--status',
      'success',
      '--limit',
      '10',
      '--json',
      'databaseId,headBranch,conclusion,createdAt',
    ],
  };
}

/** 构造下载指定运行 artifact 到临时目录的 `gh run download` 命令。 */
export function buildRunDownloadCommand(options, runId, targetDir) {
  return {
    file: 'gh',
    args: [
      'run',
      'download',
      String(runId),
      '--repo',
      options.sourceRepo,
      '--name',
      options.artifactName,
      '--dir',
      targetDir,
    ],
  };
}

/** 构造检查目标仓库是否已存在同名 Release 的 `gh release view` 命令。 */
export function buildReleaseViewCommand(options) {
  return {
    file: 'gh',
    args: ['release', 'view', options.tag, '--repo', options.releaseRepo],
  };
}

/**
 * 构造发布命令：
 * - 同名 Release 已存在：使用 `gh release upload --clobber` 追加资产（不改草稿/正式状态与说明）；
 * - 同名 Release 不存在：使用 `gh release create --draft --title "Linetest <tag>"` 创建草稿并上传资产。
 */
export function buildReleasePublishCommand(options, assetPaths, releaseExists) {
  if (releaseExists) {
    return {
      file: 'gh',
      args: [
        'release',
        'upload',
        options.tag,
        ...assetPaths,
        '--repo',
        options.releaseRepo,
        '--clobber',
      ],
    };
  }
  return {
    file: 'gh',
    args: [
      'release',
      'create',
      options.tag,
      ...assetPaths,
      '--repo',
      options.releaseRepo,
      '--draft',
      '--title',
      `Linetest ${options.tag}`,
      '--notes',
      `Linetest ${options.tag} Windows x64 构建产物（草稿）。`,
    ],
  };
}

function quoteShellArg(arg) {
  return /^[A-Za-z0-9_./:=+-]+$/u.test(arg) ? arg : JSON.stringify(arg);
}

/** 将命令对象格式化为可读的命令行文本（供 dry-run 预演与日志打印）。 */
export function formatCommand(command) {
  return [command.file, ...command.args.map(quoteShellArg)].join(' ');
}

function printUsage() {
  console.log(
    [
      '用法：node scripts/publish-windows-release.mjs <tag> [run-id] [--run-id <id>] [--dry-run | --yes]',
      '',
      '说明：',
      '  从 codexiaoke/linetest 下载指定标签的 Windows x64 Actions Artifact，校验文件名与版本后',
      '  发布到 codexiaoke/linetest-releases（默认仅 --dry-run 打印命令，显式 --yes 才真正执行）。',
      '  脚本使用本机已登录的 gh CLI 会话，不读取也不打印任何令牌。',
    ].join('\n'),
  );
}

function collectFilesInDir(dir) {
  return readdirSync(dir).filter((name) => statSync(join(dir, name)).isFile());
}

function runDryPreview(options) {
  const placeholderDir = `<tmp-dir>/linetest-win-release-${options.version}`;
  const runIdPlaceholder = options.runId ?? '<resolved-run-id>';
  const expectedAssets = [
    join(placeholderDir, `Linetest-${options.version}-win-x64.exe`),
    join(placeholderDir, `Linetest-${options.version}-win-x64.zip`),
  ];

  console.log(`[dry-run] 标签：${options.tag}（版本：${options.version}）`);
  console.log(`[dry-run] 不会调用真实 gh 或修改远端 Release；确认无误后请追加 --yes 执行。`);
  console.log('');
  if (!options.runId) {
    console.log('# 1. 查询成功完成的 Windows 打包工作流运行 ID：');
    console.log(formatCommand(buildRunListCommand(options)));
    console.log('');
  }
  console.log('# 2. 下载 Actions Artifact 到临时目录并校验文件名/版本：');
  console.log(formatCommand(buildRunDownloadCommand(options, runIdPlaceholder, placeholderDir)));
  console.log('');
  console.log('# 3. 检查发布仓库是否已有同名 Release：');
  console.log(formatCommand(buildReleaseViewCommand(options)));
  console.log('');
  console.log('# 4a. 若同名 Release 已存在（追加覆盖资产，保留发布状态与说明）：');
  console.log(formatCommand(buildReleasePublishCommand(options, expectedAssets, true)));
  console.log('');
  console.log('# 4b. 若同名 Release 不存在（新建草稿 Release 并上传资产）：');
  console.log(formatCommand(buildReleasePublishCommand(options, expectedAssets, false)));
}

function runExecute(options) {
  let runId = options.runId;
  if (!runId) {
    const listCmd = buildRunListCommand(options);
    console.log(`==> ${formatCommand(listCmd)}`);
    const stdout = execFileSync(listCmd.file, listCmd.args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const runs = JSON.parse(stdout);
    runId = selectSuccessfulRunId(runs, options.tag);
    console.log(`命中成功运行 ID：${runId}`);
  }

  const workDir = mkdtempSync(join(tmpdir(), 'linetest-win-release-'));
  try {
    const downloadCmd = buildRunDownloadCommand(options, runId, workDir);
    console.log(`==> ${formatCommand(downloadCmd)}`);
    execFileSync(downloadCmd.file, downloadCmd.args, { stdio: 'inherit' });

    const files = collectFilesInDir(workDir);
    const validatedNames = validateWindowsReleaseAssets(files, options.tag);
    const assetPaths = validatedNames.map((name) => join(workDir, name));
    console.log(`产物校验通过：${validatedNames.join(', ')}`);

    const viewCmd = buildReleaseViewCommand(options);
    console.log(`==> ${formatCommand(viewCmd)}`);
    const viewResult = spawnSync(viewCmd.file, viewCmd.args, { stdio: 'ignore' });
    if (viewResult.error) throw viewResult.error;
    const releaseExists = viewResult.status === 0;

    const publishCmd = buildReleasePublishCommand(options, assetPaths, releaseExists);
    console.log(`==> ${formatCommand(publishCmd)}`);
    execFileSync(publishCmd.file, publishCmd.args, { stdio: 'inherit' });
    console.log(
      releaseExists
        ? `已将 ${options.tag} 的 Windows 资产追加至 ${options.releaseRepo}。`
        : `已在 ${options.releaseRepo} 创建草稿 Release：${options.tag}。`,
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function isCliEntry() {
  const entry = process.argv[1];
  if (!entry) return false;
  return resolve(entry) === fileURLToPath(import.meta.url);
}

if (isCliEntry()) {
  try {
    const options = parsePublishArgs(process.argv.slice(2));
    if (options.dryRun) {
      runDryPreview(options);
    } else {
      runExecute(options);
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'HELP') {
      printUsage();
    } else {
      console.error(`错误：${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  }
}
