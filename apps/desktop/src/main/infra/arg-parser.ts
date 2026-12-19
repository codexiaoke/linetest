function literalSeparator(current: string, next = '') {
  if (process.platform !== 'win32') return false;
  return (!current && next === '\\') || !/[\s"'\\]/.test(next);
}

/** 将参数行拆分为 argv 数组，支持单双引号包裹含空格路径与反斜杠转义。 */
export function parseArgsString(raw: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | undefined;
  let escaping = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charAt(i);
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      // Windows 盘符与 UNC 路径中的分隔符是普通字符，不能把后面的目录名当成转义序列。
      if (literalSeparator(current, raw[i + 1])) {
        current += ch;
        continue;
      }
      escaping = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = undefined;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        args.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current) args.push(current);
  return args;
}
