import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

/** 比较 [major, minor, patch] 三段版本号，判断 current 是否大于等于 required。 */
function isVersionAtLeast(current, required) {
  for (let index = 0; index < 3; index += 1) {
    if (current[index] !== required[index]) return current[index] > required[index];
  }
  return true;
}

/**
 * 校验当前 Node 版本是否满足根目录 package.json 的 engines.node（仅支持 >=major.minor.patch）。
 * 读不到或格式不认识时仅输出警告并放行，避免误阻塞；明确不满足时返回 false 以提前终止门禁。
 */
function checkNodeVersion() {
  let requiredSpec;
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    requiredSpec = pkg?.engines?.node;
  } catch (error) {
    console.warn(
      '警告：无法读取根目录 package.json，已跳过 Node 版本前置检查：',
      error instanceof Error ? error.message : String(error),
    );
    return true;
  }
  if (typeof requiredSpec !== 'string') {
    console.warn('警告：package.json 未声明 engines.node，已跳过 Node 版本前置检查。');
    return true;
  }
  const requiredMatch = requiredSpec.trim().match(/^>=\s*(\d+)\.(\d+)\.(\d+)$/);
  if (!requiredMatch) {
    console.warn(
      `警告：无法识别 engines.node 格式（${requiredSpec}），仅支持 >=主版本.次版本.修订号，已跳过 Node 版本前置检查。`,
    );
    return true;
  }
  const currentMatch = process.versions.node.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!currentMatch) {
    console.warn(
      `警告：无法解析当前 Node 版本（${process.versions.node}），已跳过 Node 版本前置检查。`,
    );
    return true;
  }
  const required = [Number(requiredMatch[1]), Number(requiredMatch[2]), Number(requiredMatch[3])];
  const current = [Number(currentMatch[1]), Number(currentMatch[2]), Number(currentMatch[3])];
  if (!isVersionAtLeast(current, required)) {
    console.error(
      `Node 版本不满足门禁要求：当前为 v${process.versions.node}，要求 ${requiredSpec.trim()}。请执行 nvm use 切换 Node 版本后重试。`,
    );
    return false;
  }
  return true;
}

const steps = [
  ['格式', 'format:check'],
  ['ESLint', 'lint'],
  ['TypeScript', 'typecheck'],
  ['包边界', 'check:boundaries'],
  ['Vitest', 'test'],
  ['桌面构建', 'build'],
];

if (!checkNodeVersion()) {
  process.exitCode = 1;
} else {
  for (const [label, script] of steps) {
    const start = performance.now();
    console.log('\n开始' + label);
    // 复用当前 pnpm 的 JS 入口，在 Windows 也无需经 shell 转义命令。
    const result = spawnSync(process.execPath, [process.env.npm_execpath, 'run', script], {
      cwd: root,
      stdio: 'inherit',
    });
    const elapsed = ((performance.now() - start) / 1000).toFixed(2) + 's';
    if (result.error || result.status !== 0) {
      console.error(
        label + '失败 (' + elapsed + ')',
        result.error?.message ?? result.signal ?? result.status,
      );
      process.exitCode = result.status ?? 1;
      break;
    }
    console.log(label + '通过 (' + elapsed + ')');
  }
}
