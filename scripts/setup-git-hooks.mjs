#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { URL, fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

// 仅在存在 .git 目录或 worktree 指针文件时配置本地钩子，避免源码包或无 Git 环境报错。
if (existsSync(resolve(repoRoot, '.git'))) {
  const result = spawnSync('git', ['config', 'core.hooksPath', '.githooks'], {
    cwd: repoRoot,
    stdio: 'ignore',
  });
  if (result.error && process.env.CI !== 'true') {
    console.warn(`[hooks] Skipped configuring core.hooksPath: ${result.error.message}`);
  }
}
