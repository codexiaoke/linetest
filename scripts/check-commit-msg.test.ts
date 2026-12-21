import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import {
  formatValidationFailure,
  stripGitCommitNoise,
  validateCommitMessage,
} from './check-commit-msg.mjs';

const scriptPath = fileURLToPath(new URL('./check-commit-msg.mjs', import.meta.url));

it('放行合规的英文 Conventional Commits，支持 scope、多 scope 与破坏性标记', () => {
  expect(validateCommitMessage('feat(director): add multi-shot plan preview')).toMatchObject({
    ok: true,
    parsed: {
      type: 'feat',
      scope: 'director',
      breaking: false,
      subject: 'add multi-shot plan preview',
    },
  });

  expect(validateCommitMessage('fix(speech,skills): pass MiniMax emotion param')).toMatchObject({
    ok: true,
    parsed: {
      type: 'fix',
      scope: 'speech,skills',
      breaking: false,
    },
  });

  expect(validateCommitMessage('feat(contracts)!: require schema version 2')).toMatchObject({
    ok: true,
    parsed: {
      type: 'feat',
      scope: 'contracts',
      breaking: true,
    },
  });

  expect(validateCommitMessage('docs: document commit hook and PR title rules')).toMatchObject({
    ok: true,
    parsed: {
      type: 'docs',
      scope: undefined,
      breaking: false,
      subject: 'document commit hook and PR title rules',
    },
  });
});

it('提交标题、正文与 PR 标题出现中日韩文字或全角标点时拒绝并指出所在行', () => {
  const header = validateCommitMessage('docs: 补充本地提交钩子与 PR 标题规范');
  expect(header.ok).toBe(false);
  expect(header.errors.join('\n')).toContain('English only');

  const body = validateCommitMessage('feat(skills): rebuild UI from screenshots\n\n照截图重搭界面');
  expect(body.ok).toBe(false);
  expect(body.errors.join('\n')).toContain('照截图重搭界面');

  expect(validateCommitMessage('fix(agent): quote the label「Export」').ok).toBe(false);
  expect(validateCommitMessage('feat(i18n): ローカライズ', { mode: 'pr-title' }).ok).toBe(false);
  expect(
    validateCommitMessage(
      'fix(export): keep audio length\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>',
    ).ok,
  ).toBe(true);
});

it('放行 Git 自动生成的 Merge / Revert / autosquash 提交，但 PR 标题模式不豁免', () => {
  expect(validateCommitMessage("Merge branch 'main' into feat/i18n")).toMatchObject({
    ok: true,
    skipped: true,
  });
  expect(validateCommitMessage('Revert "feat(core): add ripple mode"')).toMatchObject({
    ok: true,
    skipped: true,
  });
  expect(validateCommitMessage('fixup! fix(audio): clamp gain envelope')).toMatchObject({
    ok: true,
    skipped: true,
  });

  expect(validateCommitMessage("Merge branch 'main'", { mode: 'pr-title' }).ok).toBe(false);
});

it('拒绝无前缀乱写、全角冒号、非法 type、空泛占位词、句号结尾及缺空行正文', () => {
  expect(validateCommitMessage('随便改一下代码').ok).toBe(false);
  expect(validateCommitMessage('update: something').ok).toBe(false);
  expect(validateCommitMessage('feat：中文冒号').errors.join('\n')).toContain('半角冒号');
  expect(validateCommitMessage('fix: wip').ok).toBe(false);
  expect(validateCommitMessage('fix: changes').ok).toBe(false);
  expect(validateCommitMessage('feat(core): add ripple mode.').ok).toBe(false);
  expect(validateCommitMessage('docs: update notes.').ok).toBe(false);

  const missingBlank = validateCommitMessage('feat(core): add cut\nbody without blank line');
  expect(missingBlank.ok).toBe(false);
  expect(missingBlank.errors.join('\n')).toContain('空行');

  const withBlank = validateCommitMessage('feat(core): add cut\n\ndetails here');
  expect(withBlank.ok).toBe(true);
});

it('正确剥离 Git 注释与 --verbose diff 裁剪线后的内容', () => {
  const raw = [
    'fix(export): align narration loudness',
    '',
    '# Please enter the commit message',
    '# ------------------------ >8 ------------------------',
    'diff --git a/README.md b/README.md',
    '+arbitrary non-conventional text',
  ].join('\n');

  expect(stripGitCommitNoise(raw)).toBe('fix(export): align narration loudness');
  expect(validateCommitMessage(raw).ok).toBe(true);
});

it('CLI 入口支持文件模式和 --title 环境变量模式并输出双语提示', () => {
  const dir = mkdtempSync(join(tmpdir(), 'linetest-commit-msg-'));
  try {
    const validFile = join(dir, 'COMMIT_EDITMSG_OK');
    const invalidFile = join(dir, 'COMMIT_EDITMSG_BAD');
    writeFileSync(validFile, 'chore(release): prepare v0.3.1\n', 'utf8');
    writeFileSync(invalidFile, '乱写的提交\n', 'utf8');

    const okRun = spawnSync(process.execPath, [scriptPath, validFile], { encoding: 'utf8' });
    expect(okRun.status).toBe(0);

    const badRun = spawnSync(process.execPath, [scriptPath, invalidFile], { encoding: 'utf8' });
    expect(badRun.status).toBe(1);
    expect(badRun.stderr).toContain('[commit-lint] Invalid Commit message');
    expect(badRun.stderr).toContain('Allowed types');

    const titleOk = spawnSync(process.execPath, [scriptPath, '--title'], {
      encoding: 'utf8',
      env: { ...process.env, PR_TITLE: 'feat(i18n): add English workbench copy' },
    });
    expect(titleOk.status).toBe(0);

    const titleBad = spawnSync(process.execPath, [scriptPath, '--title'], {
      encoding: 'utf8',
      env: { ...process.env, PR_TITLE: 'Add English workbench copy' },
    });
    expect(titleBad.status).toBe(1);
    expect(titleBad.stderr).toContain('[commit-lint] Invalid PR title');

    expect(formatValidationFailure(validateCommitMessage('bad'), 'commit')).toContain(
      'feat(director): add multi-shot plan preview',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
