// 此入口复制到随包 Pi 旁，仅由隔离子进程执行。认证交给 Pi，凭据不进入参数或输出。
import { redactBuiltinText } from './protect-history.ts';
import { builtinModels } from '@earendil-works/pi-ai/providers/all';

try {
  const [, , provider, id] = process.argv;
  const models = builtinModels();
  const model = models.getModel(provider, id);
  if (!model) throw new Error('随包目录中找不到所选模型');
  const result = await models.completeSimple(
    model,
    {
      messages: [{ role: 'user', content: 'Hi', timestamp: 0 }],
    },
    // Pi 1.9.0 会将 OpenAI Responses 的输出上限提高到协议要求的最小值 16。
    { maxTokens: 1, maxRetries: 0 },
  );
  if (result.stopReason === 'error' || result.stopReason === 'aborted')
    throw new Error(result.errorMessage || '厂商未能完成连接测试');
  process.stdout.write('ok');
} catch (error) {
  const key = process.env[process.env.LINETEST_BUILTIN_KEY_ENV];
  const message = error instanceof Error ? error.message : '连接测试失败';
  process.stderr.write(redactBuiltinText(message, key).slice(0, 400));
  process.exitCode = 1;
}
