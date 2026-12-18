import { delimiter, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, vi } from 'vitest';

const fixtures = new Set<string>();
afterEach(() => fixtures.clear());

/** 登记合成脚本，Windows 下沿用真实二进制的文件名，以覆盖同目录查找和 PATH 优先级。 */
export function nodeExecutable(directory: string, name: string) {
  const file = join(directory, process.platform === 'win32' ? name + '.exe' : name);
  fixtures.add(file);
  return file;
}

function fixtureArgs(command: string, args: string[], options?: { env?: NodeJS.ProcessEnv }) {
  const paths = options?.env?.PATH ?? process.env.PATH ?? '';
  const candidates = isAbsolute(command)
    ? [command]
    : paths.split(delimiter).map((dir) => join(dir, command + '.exe'));
  const file = candidates.find((path) => fixtures.has(path));
  return file ? [process.execPath, [file, ...args]] : [command, args];
}

// Win32 不识别 shebang。仅在显式引入此夹具的测试中，给登记过的脚本补上解释器。
// 实际创建子进程，保持参数、环境、管道背压、退出码、超时与中止行为。
vi.mock('node:child_process', async (original) => {
  const native = await original<typeof import('node:child_process')>();
  if (process.platform !== 'win32') return native;
  function wrap(run: CallableFunction) {
    return (
      command: string,
      args: string[],
      options?: { env?: NodeJS.ProcessEnv },
      ...rest: unknown[]
    ) => Reflect.apply(run, undefined, [...fixtureArgs(command, args, options), options, ...rest]);
  }
  const execFile = wrap(native.execFile);
  Object.defineProperty(execFile, promisify.custom, { value: wrap(promisify(native.execFile)) });
  return { ...native, spawn: wrap(native.spawn), execFile };
});
