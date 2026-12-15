import type { RequestPermissionRequest } from '@agentclientprotocol/sdk';
import { z } from 'zod';
import { recognitionPrivacy } from '../../domains/speech/index.js';

const argv = z.array(z.string());
const command = z.union([z.string(), argv]).optional().catch(undefined);
const inputSchema = z.object({
  command,
  cmd: command,
  argv: command,
  args: argv.optional().catch(undefined),
  cwd: z.string().optional().catch(undefined),
});

/** 除已配置凭据外，还要遮住命令自带的临时口令。先脱敏后截断，避免截断后留下密钥前缀。 */
export function permissionText(value: string, redact: (text: string) => string, limit = 512) {
  const safe = redact(value)
    .replace(/\b((?:Bearer|Basic)\s+)[^\s"',;]+/gi, '$1[已隐藏]')
    .replace(
      /((?:--[\w-]*(?:key|token|password|secret)[\w-]*|-k|\b[\w-]*(?:api[_-]?key|token|password|secret))["']?\s*(?:[=:]\s*|\s+))(?:"[^"]*"|'[^']*'|[^\s;,]+)/gi,
      '$1[已隐藏]',
    )
    .trim();
  return safe.length > limit ? safe.slice(0, limit) + '…' : safe;
}

function extractCommandArgv(input: z.infer<typeof inputSchema> | undefined) {
  const raw = [input?.command, input?.cmd, input?.argv].find((value) =>
    Array.isArray(value) ? value.some((arg) => arg.trim()) : value?.trim(),
  );
  return {
    raw,
    argv: [...(Array.isArray(raw) ? raw : [raw ?? '']), ...(input?.args ?? [])],
  };
}

function collectPermissionPaths(
  call: RequestPermissionRequest['toolCall'],
  redact: (text: string) => string,
): string[] {
  const files = new Set<string>();
  for (const entry of [...(call.locations ?? []), ...(call.content ?? [])]) {
    if (!('path' in entry) || typeof entry.path !== 'string') continue;
    const path = permissionText(entry.path, redact);
    if (path) files.add(path);
    if (files.size === 12) break;
  }
  return [...files];
}

/** ACP 可分别提供命令数组、命令行或程序和参数。只摘录许可判断所需字段，绝不拼入补丁正文。 */
export function permissionDetails(
  call: RequestPermissionRequest['toolCall'],
  redactSecrets: (text: string) => string,
) {
  const input = inputSchema.safeParse(call.rawInput).data;
  const { raw, argv: commandArgv } = extractCommandArgv(input);
  // 复用现有参数脱敏器收集带空格的口令；只用它遮盖凭据，不改写实际展示的命令。
  const args = commandArgv.map((arg) => JSON.stringify(arg)).join(' ');
  const { redact } = recognitionPrivacy(args, redactSecrets);
  const commandText = raw && permissionText(commandArgv.join(' '), redact, 4096);
  const title = call.title && permissionText(call.title, redact);
  const cwd = input?.cwd && permissionText(input.cwd, redact);
  const paths = collectPermissionPaths(call, redact);
  const details = {
    ...(title && { title }),
    ...(commandText && { command: commandText }),
    ...(cwd && { cwd }),
    paths,
  };
  const description =
    [title, commandText !== title && commandText, cwd && '在：' + cwd, ...paths]
      .filter(Boolean)
      .join('\n') || '请求权限';
  return { details, description };
}
