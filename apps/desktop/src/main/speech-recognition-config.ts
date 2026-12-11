import type { SpeechRecognitionConfig } from '@linetest/contracts';
import { parseArgsString } from './mcp-speech-client.js';

const MASK = '[已隐藏]';
// 与配音网关的 api-key、token、secret、-k 规则一致，也处理本地识别服务常用的密码参数。
const secretFlag = /^(?:--(?:api[-_]?key|(?:auth[-_]?)?token|secret|password)|-k)(?:=(.*))?$/is;

function quoteArg(token: string) {
  return /[\s"'\\]/.test(token) ? '"' + token.replace(/["\\]/g, '\\$&') + '"' : token;
}

/** 同一次调用用原配置生成脱敏器，即使用户中途换了服务，旧服务的回显仍按旧凭据处理。 */
export function recognitionPrivacy(args: string, redactPlugin: (text: string) => string) {
  const tokens = parseArgsString(args);
  const secrets = new Set<string>();
  const publicTokens = tokens.map((token, index) => {
    const flag = secretFlag.exec(token);
    const previous = secretFlag.exec(tokens[index - 1] ?? '');
    const isValue = previous && previous[1] === undefined;
    const secret = flag?.[1] ?? (isValue ? token : '');
    if (!secret) return token;
    secrets.add(secret);
    const credential = /^(?:Bearer|Basic)[\s;]+(.+)$/i.exec(secret)?.[1];
    if (credential) secrets.add(credential);
    return flag?.[1] ? token.slice(0, token.indexOf('=') + 1) + MASK : MASK;
  });
  const variants = new Set(
    [...secrets].flatMap((value) => [
      value,
      JSON.stringify(value).slice(1, -1),
      new URLSearchParams({ value }).toString().slice('value='.length),
      encodeURIComponent(Buffer.from(value).toString('utf8')),
    ]),
  );
  const pattern = variants.size
    ? new RegExp(
        [...variants]
          .sort((a, b) => b.length - a.length)
          .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
          .join('|'),
        'gu',
      )
    : undefined;
  const redact = (text: string) => redactPlugin(pattern ? text.replace(pattern, () => MASK) : text);
  // 按 argv 隐藏值，避免原文的引号、反斜杠导致明文匹配漏掉被拆开的凭据。
  const publicArgs = redact(secrets.size ? publicTokens.map(quoteArg).join(' ') : args);
  return { redact, publicArgs, hasSecret: secrets.size > 0 || args !== publicArgs };
}

/** 原样回填的摘要只对同一命令有效，修改参数或命令须重新输入凭据，避免把占位符写入配置。 */
export function resolveSavedSpeechRecognitionConfig(
  previous: SpeechRecognitionConfig,
  next: SpeechRecognitionConfig,
  redactPlugin: (text: string) => string,
): SpeechRecognitionConfig {
  if (next.driver !== 'mcp') return next;
  const command = next.command.trim();
  if (previous.driver === 'mcp') {
    const { publicArgs, redact, hasSecret } = recognitionPrivacy(previous.args, redactPlugin);
    const sameCommand = command === redact(previous.command.trim());
    if (sameCommand && next.args === publicArgs) {
      return {
        ...next,
        command: previous.command.trim(),
        args: previous.args,
        toolName: next.toolName === redact(previous.toolName) ? previous.toolName : next.toolName,
      };
    }
    if (
      hasSecret &&
      [command, next.args, next.toolName].some(
        (value) => value.includes(MASK) || value.includes('[REDACTED]'),
      )
    )
      throw new Error('修改启动命令或参数后，请重新填写已隐藏的凭据');
  }
  return { ...next, command };
}
