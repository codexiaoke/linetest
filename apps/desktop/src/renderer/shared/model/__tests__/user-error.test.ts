import { expect, it } from 'vitest';
import { userError } from '../user-error';
import { assetDuration } from '../workbench-view';

it('保留可操作的中文提示，隐藏调用名、原始异常与内部路径', () => {
  const prefix = "Error invoking remote method 'workbench:dispatch': Error: ";
  expect(userError(Error(prefix + '请先打开作品'))).toBe('请先打开作品');
  for (const message of [
    '自定义画面未在当前作品中引用：scenes/.staging/intro.ts',
    '文件已删除：assets/a.wav',
    '缺少 assets\\文件.mov',
    'ENOENT: no such file or directory',
    '出错了：/Users/test/private.mov',
  ]) {
    const text = userError(Error(prefix + message));
    expect(text).not.toMatch(/workbench|Error|ENOENT|scenes|assets|staging|Users/);
    expect(text).toMatch(/请/);
  }
});

it.each([
  [18.99, '0:18'],
  [84, '1:24'],
  [3600, '1:00:00'],
  [3723, '1:02:03'],
] as const)('素材 %s 秒显示 %s', (seconds, expected) => {
  expect(assetDuration(seconds * 60000)).toBe(expected);
});
