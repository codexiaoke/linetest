import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { CaptureEventsSchema, type AssetRecord, type CaptureEvents } from '@linetest/contracts';
import { workPath } from '../../infra/acp-policy.js';

/** 新旧旁车共享作品围栏与独立普通文件检查，未登记旁车的素材没有点击或等待区间。 */
export async function captureEventsForPath(
  directory: string,
  mediaPath: string,
  options: { required?: boolean; signal?: AbortSignal } = {},
): Promise<CaptureEvents> {
  const empty = () => CaptureEventsSchema.parse({ clicks: [] });
  if (!mediaPath.startsWith('assets/captures/') || !extname(mediaPath)) return empty();
  const path = workPath(directory, mediaPath.slice(0, -extname(mediaPath).length) + '.events.json');
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (!options.required && error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return empty();
    throw error;
  }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('点击轨迹必须是作品内的独立文件');
    const raw: unknown = JSON.parse(
      await file.readFile({ encoding: 'utf8', signal: options.signal }),
    );
    return CaptureEventsSchema.parse(Array.isArray(raw) ? { clicks: raw } : raw);
  } finally {
    await file.close();
  }
}

/** IPC 按登记项派生同目录的事件名，不接受调用方路径或外部文件引用。 */
export function registeredCaptureEvents(directory: string, asset: AssetRecord) {
  const path = asset.location.kind === 'archived' ? asset.location.path : '';
  return captureEventsForPath(directory, /^assets\/captures\/[^/]+$/.test(path) ? path : '');
}
