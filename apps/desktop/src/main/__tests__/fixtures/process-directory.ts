import { rm } from 'node:fs/promises';

/** 仅清理已关闭宿主的独占测试目录。Windows 有时会延迟释放子进程工作目录或缓存句柄。
 * 异步退避不会阻塞剩余的退出回调，重试用尽仍将错误交给测试框架。 */
export function removeProcessFixture(root: string) {
  return rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
}
