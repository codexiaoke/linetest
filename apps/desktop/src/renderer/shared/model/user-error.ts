/** 只向用户展示可读原因。内部路径、原生调用栈与无法解释的异常改用对应操作的提示。 */
export function userError(error: unknown, fallback = '暂时无法完成操作，请重试。'): string {
  const raw = error instanceof Error ? error.message : error;
  if (typeof raw !== 'string') return fallback;
  const reason = raw
    .trim()
    .replace(/^(?:(?:Error invoking remote method ['"][^'"]+['"]|\w*Error):\s*)+/i, '')
    .replace(/^Command failed:[^\n]*\n(?=\S)/, '')
    .trim();
  if (/自定义画面未在当前作品中引用/.test(reason)) return '画面已变更，请重新打开预览。';
  if (
    !/\p{Script=Han}/u.test(reason) ||
    /\bE[A-Z]{3,}\b|\b\w*Error:|\bCommand failed:|\bworkbench:|^[{[]/.test(reason) ||
    /(?:scenes|assets|\.linetest|snapshots|exports)[\\/]|\.staging|linetest\.json|file:\/\/|(?:^|[\s："'(])(?:[a-z]:)?[\\/]|\n\s*at |Error invoking remote method/i.test(
      reason,
    )
  )
    return fallback;
  return reason;
}
