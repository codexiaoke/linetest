import { expect, it } from 'vitest';
import { parseArgsString } from '../arg-parser.js';

it('含空格路径、引号和转义空格保留参数边界', () => {
  expect(parseArgsString('"/tmp/server app" --name="a\\"b" x\\ y')).toEqual([
    '/tmp/server app',
    '--name=a"b',
    'x y',
  ]);
});

it('本机绝对路径与序列化后的路径均可交给 MCP 子进程', () => {
  const file =
    process.platform === 'win32' ? 'C:\\Program Files\\语音\\工具.mjs' : '/tmp/语音 工具.mjs';
  expect(parseArgsString('"' + file + '"')).toEqual([file]);
  expect(parseArgsString(JSON.stringify(file))).toEqual([file]);
  if (process.platform === 'win32')
    expect(parseArgsString('"\\\\host\\share\\asr"')).toEqual(['\\\\host\\share\\asr']);
});
