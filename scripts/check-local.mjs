import { spawnSync } from 'node:child_process';
import { fileURLToPath, URL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const steps = [
  ['格式', 'format:check'],
  ['ESLint', 'lint'],
  ['TypeScript', 'typecheck'],
  ['包边界', 'check:boundaries'],
  ['Vitest', 'test'],
  ['桌面构建', 'build'],
];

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
