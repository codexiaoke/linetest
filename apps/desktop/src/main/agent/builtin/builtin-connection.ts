import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BuiltinDirectorConfig } from '@linetest/contracts';
import { builtinEnvironment, type builtinFiles } from './builtin-director.js';
import { builtinModel } from './builtin-provider-catalog.js';
import { builtinSystemEnvironment, electronNodeExecutable } from '../acp/agent-process.js';
import { redactBuiltinText } from './builtin-director-redaction.js';

/** 最小连接测试不传作品内容。拒绝重定向，防止凭据随请求转往未确认端点。 */
async function testCustomConnection(config: BuiltinDirectorConfig) {
  const response = await fetch(config.baseUrl + '/models', {
    headers: { Authorization: 'Bearer ' + config.apiKey },
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  }).catch(() => {
    throw new Error('无法连接模型接口，请检查地址和网络');
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const detail = body && typeof body === 'object' && 'error' in body ? body.error : undefined;
    const message =
      detail &&
      typeof detail === 'object' &&
      'message' in detail &&
      typeof detail.message === 'string'
        ? detail.message
        : response.statusText;
    throw new Error(
      '模型服务返回 HTTP ' +
        response.status +
        ' ' +
        redactBuiltinText(message, config.apiKey).slice(0, 300),
    );
  }
  if (!body || typeof body !== 'object' || !('data' in body) || !Array.isArray(body.data))
    throw new Error('接口未返回 OpenAI 兼容模型列表，请检查地址');
}

/** 由宿主持有短命 Pi 子进程，20 秒强制回收。独立 HOME 和内存认证避免读写活动会话。 */
export async function testBuiltinConnection(
  config: BuiltinDirectorConfig,
  files: ReturnType<typeof builtinFiles>,
) {
  const key = config.apiKey;
  if (!key) throw new Error('未配置模型 Key');
  if (config.provider === 'openai_compatible') return testCustomConnection(config);
  if (!files) throw new Error('内置导演随包文件缺失，请重新安装');
  const { keyEnv } = builtinModel(config, files.catalog);
  const directory = mkdtempSync(join(tmpdir(), 'linetest-connection-'));
  try {
    await new Promise<void>((resolve, reject) => {
      execFile(
        electronNodeExecutable(),
        [files.probe, config.provider, config.model],
        {
          cwd: directory,
          env: {
            ...builtinSystemEnvironment(),
            PATH: '',
            ...builtinEnvironment(directory, directory, keyEnv, key),
            ELECTRON_RUN_AS_NODE: '1',
          },
          timeout: 20_000,
          killSignal: 'SIGKILL',
          maxBuffer: 32 * 1024,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          // 原始错误可能含厂商回显的凭据，只把脱敏后的诊断带出子进程。
          if (error?.killed) return reject(new Error('连接测试超时（20 秒）'));
          if (error)
            return reject(
              new Error(redactBuiltinText(stderr.trim(), key).slice(0, 400) || '连接测试未能完成'),
            );
          if (stdout !== 'ok') return reject(new Error('连接测试未收到厂商响应'));
          resolve();
        },
      );
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
