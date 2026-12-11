import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

/** 清除模型接口错误中的明文、URL 与 JSON 转义密钥，避免进入 UI 或持久化日志。 */
export function redactBuiltinText(value: string, key?: string) {
  if (!key) return value;
  for (const token of [JSON.stringify(key).slice(1, -1), encodeURIComponent(key), key])
    value = value.replaceAll(token, '[已隐藏]');
  return value;
}

/** 厂商有时在错误正文中回显请求凭据。替换完成消息后 Pi 才会将其写入私有 JSONL。 */
export default function protectBuiltinHistory(pi: ExtensionAPI) {
  const key = process.env.LINETEST_BUILTIN_MODEL_KEY;
  if (!key) throw new Error('未配置模型 Key');
  pi.on('message_end', ({ message }) => {
    let changed = false;
    const safe = JSON.stringify(message, (_name, value: unknown) => {
      if (typeof value !== 'string') return value;
      const text = redactBuiltinText(value, key);
      if (text !== value) changed = true;
      return text;
    });
    // 结构来自当前 Pi 进程，只替换字段文本；保留协议用角色以满足 message_end 契约。
    if (changed) return { message: { ...JSON.parse(safe), role: message.role } };
  });
}
