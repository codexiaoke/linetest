import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import {
  buildReleasePublishCommand,
  buildReleaseViewCommand,
  buildRunDownloadCommand,
  buildRunListCommand,
  formatCommand,
  parsePublishArgs,
  parseTagVersion,
  selectSuccessfulRunId,
  validateWindowsReleaseAssets,
} from './publish-windows-release.mjs';

const scriptPath = fileURLToPath(new URL('./publish-windows-release.mjs', import.meta.url));

it('默认 dry-run 解析标签与可选 run id，显式 --yes 才关闭 dry-run', () => {
  const defaultOpts = parsePublishArgs(['v0.1.3']);
  expect(defaultOpts).toEqual({
    tag: 'v0.1.3',
    version: '0.1.3',
    runId: undefined,
    dryRun: true,
    sourceRepo: 'codexiaoke/linetest',
    releaseRepo: 'codexiaoke/linetest-releases',
    workflow: 'windows-package.yml',
    artifactName: 'linetest-win-x64',
  });

  const withRunId = parsePublishArgs(['v0.1.4-beta.1', '--run-id', '987654321', '--yes']);
  expect(withRunId).toMatchObject({
    tag: 'v0.1.4-beta.1',
    version: '0.1.4-beta.1',
    runId: '987654321',
    dryRun: false,
  });

  const positionalRunId = parsePublishArgs(['v0.2.0', '123456']);
  expect(positionalRunId.runId).toBe('123456');
  expect(positionalRunId.dryRun).toBe(true);
});

it('拒绝非法标签、非数字 run id 以及冲突参数', () => {
  expect(() => parseTagVersion('0.1.3')).toThrow('标签格式无效');
  expect(() => parseTagVersion('v0.1')).toThrow('标签格式无效');
  expect(() => parsePublishArgs([])).toThrow('请指定发布标签');
  expect(() => parsePublishArgs(['v0.1.3', '--run-id', 'abc'])).toThrow('run id 必须为纯数字');
  expect(() => parsePublishArgs(['v0.1.3', '--yes', '--dry-run'])).toThrow('不能同时使用');
});

it('按标签与版本号严格校验 Windows 产物文件名，拒绝版本不匹配或多余文件', () => {
  expect(
    validateWindowsReleaseAssets(
      ['Linetest-0.1.3-win-x64.zip', 'Linetest-0.1.3-win-x64.exe'],
      'v0.1.3',
    ),
  ).toEqual(['Linetest-0.1.3-win-x64.exe', 'Linetest-0.1.3-win-x64.zip']);

  expect(
    validateWindowsReleaseAssets(
      ['Linetest-0.1.3-win-x64.exe', 'Linetest-0.1.3-win-x64.zip', 'latest.yml'],
      'v0.1.3',
    ),
  ).toEqual(['Linetest-0.1.3-win-x64.exe', 'Linetest-0.1.3-win-x64.zip', 'latest.yml']);

  expect(() => validateWindowsReleaseAssets(['Linetest-0.1.3-win-x64.exe'], 'v0.1.3')).toThrow(
    '缺少必需的 Windows 发布产物：Linetest-0.1.3-win-x64.zip',
  );

  expect(() =>
    validateWindowsReleaseAssets(
      ['Linetest-0.1.2-win-x64.exe', 'Linetest-0.1.2-win-x64.zip'],
      'v0.1.3',
    ),
  ).toThrow('不匹配或未预期的文件');
});

it('从工作流运行列表挑选最新成功运行 ID', () => {
  const id = selectSuccessfulRunId(
    [
      {
        databaseId: 100,
        headBranch: 'v0.1.3',
        conclusion: 'failure',
        createdAt: '2026-12-10T03:00:00Z',
      },
      {
        databaseId: 101,
        headBranch: 'v0.1.3',
        conclusion: 'success',
        createdAt: '2026-12-10T01:00:00Z',
      },
      {
        databaseId: 102,
        headBranch: 'v0.1.3',
        conclusion: 'success',
        createdAt: '2026-12-10T02:00:00Z',
      },
      {
        databaseId: 103,
        headBranch: 'v0.1.4',
        conclusion: 'success',
        createdAt: '2026-12-10T04:00:00Z',
      },
    ],
    'v0.1.3',
  );
  expect(id).toBe('102');
  expect(() => selectSuccessfulRunId([], 'v0.1.3')).toThrow('未找到标签 v0.1.3');
});

it('构造 gh 查询、下载与 Release 创建/追加命令且 CLI 默认仅 dry-run 打印', () => {
  const opts = parsePublishArgs(['v0.1.3', '--run-id', '555']);
  expect(buildRunListCommand(opts)).toEqual({
    file: 'gh',
    args: [
      'run',
      'list',
      '--repo',
      'codexiaoke/linetest',
      '--workflow',
      'windows-package.yml',
      '--branch',
      'v0.1.3',
      '--status',
      'success',
      '--limit',
      '10',
      '--json',
      'databaseId,headBranch,conclusion,createdAt',
    ],
  });
  expect(buildRunDownloadCommand(opts, '555', '/tmp/win')).toEqual({
    file: 'gh',
    args: [
      'run',
      'download',
      '555',
      '--repo',
      'codexiaoke/linetest',
      '--name',
      'linetest-win-x64',
      '--dir',
      '/tmp/win',
    ],
  });
  expect(buildReleaseViewCommand(opts)).toEqual({
    file: 'gh',
    args: ['release', 'view', 'v0.1.3', '--repo', 'codexiaoke/linetest-releases'],
  });

  const assets = ['/tmp/win/Linetest-0.1.3-win-x64.exe', '/tmp/win/Linetest-0.1.3-win-x64.zip'];
  const uploadCmd = buildReleasePublishCommand(opts, assets, true);
  expect(uploadCmd.args).toEqual([
    'release',
    'upload',
    'v0.1.3',
    ...assets,
    '--repo',
    'codexiaoke/linetest-releases',
    '--clobber',
  ]);
  const createCmd = buildReleasePublishCommand(opts, assets, false);
  expect(createCmd.args).toEqual([
    'release',
    'create',
    'v0.1.3',
    ...assets,
    '--repo',
    'codexiaoke/linetest-releases',
    '--draft',
    '--title',
    'Linetest v0.1.3',
    '--notes',
    'Linetest v0.1.3 Windows x64 构建产物（草稿）。',
  ]);
  expect(formatCommand(createCmd)).toContain('--title "Linetest v0.1.3"');

  // CLI 默认 dry-run，直接退出 0 且不调用真实 gh。
  const cli = spawnSync(process.execPath, [scriptPath, 'v0.1.3'], { encoding: 'utf8' });
  expect(cli.status).toBe(0);
  expect(cli.stdout).toContain('[dry-run]');
  expect(cli.stdout).toContain('gh release upload v0.1.3');
  expect(cli.stdout).toContain('gh release create v0.1.3');
});
