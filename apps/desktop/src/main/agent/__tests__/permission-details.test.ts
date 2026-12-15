import { expect, it } from 'vitest';
import { permissionDetails } from '../acp/permission-details.js';
import { redactBuiltinText } from '../builtin/builtin-director-redaction.js';

const redact = (text: string) => redactBuiltinText(text, 'test+key');

it.each([
  { command: ['查看', '片名'] },
  { cmd: '查看', args: ['片名'] },
  { command: '', argv: ['查看', '片名'] },
  { cmd: ['查看', '片名'] },
])('兼容命令字段 %j，保留工作目录、去重文件路径，排除补丁正文', (rawInput) => {
  const card = permissionDetails(
    {
      toolCallId: 'call',
      title: '查看片名',
      rawInput: { ...rawInput, cwd: '/临时目录' },
      locations: [{ path: '片名.txt' }],
      content: [{ type: 'diff', path: '片名.txt', newText: '秘密正文' }],
    },
    redact,
  );
  expect(card.details).toEqual({
    title: '查看片名',
    command: '查看 片名',
    cwd: '/临时目录',
    paths: ['片名.txt'],
  });
  expect(card.description).not.toContain('秘密正文');
});

it('权限内容在截断前清除密钥、含空格的参数和认证头', () => {
  const card = permissionDetails(
    {
      toolCallId: 'call',
      title: '测试 test+key',
      locations: [{ path: '/test%2Bkey/file' }],
      rawInput: {
        cwd: '/test+key',
        argv: [
          '查看',
          '--api-key',
          'private key',
          '-H',
          'Authorization: Bearer credential',
          'x'.repeat(5000),
        ],
      },
    },
    redact,
  );
  expect(JSON.stringify(card)).not.toMatch(/private| key|test\+key|test%2Bkey|credential/i);
  expect(card.details.command?.length).toBeLessThanOrEqual(4097);
  expect(card.details.command).toMatch(/已隐藏.*…$/);
  expect(
    permissionDetails(
      { toolCallId: 'call', rawInput: { command: '查看 --password="test pass"' } },
      redact,
    ).details.command,
  ).toBe('查看 --password=[已隐藏]');
});
