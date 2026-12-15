import { mkdirSync } from 'node:fs';
import { extname } from 'node:path';
import type { AspectRatio } from '@linetest/contracts';
import { workPath } from '../../infra/acp-policy.js';
import { createFileAtomic } from '../../infra/atomic-fs.js';

/** 发布产物写入参数：只接受宿主生成的后缀，回执返回实际发布的相对路径。 */
export interface WritePublishFileOptions {
  readonly directory: string;
  readonly title: string;
  readonly suffix: string;
  readonly extension: 'txt' | 'png';
  readonly content: string | Buffer;
}

/** 用户标题仅参与文件名，不得解释为目录。限制长度以容纳导出序号和后缀。 */
export function safeExportTitle(workTitle: string) {
  return [...workTitle.replace(/[^\p{L}\p{N} _-]/gu, '_').trim()].slice(0, 40).join('') || '作品';
}

/** 成片标题保留中文标点，过滤目录分隔符、控制字符和 Windows 设备名，给临时名和重名序号留空间。 */
export function videoExportName(title: string, ratio: AspectRatio, cutTitle?: string) {
  function clean(value: string, maxBytes: number) {
    let name = '';
    for (const char of value.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').replace(/^[\s.~]+/, '')) {
      if (Buffer.byteLength(name + char) > maxBytes) break;
      name += char;
    }
    return name.replace(/[.\s]+$/, '') || '作品';
  }
  const base = clean(title, cutTitle ? 128 : 176);
  const prefix = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(base) ? '_' : '';
  const cut = cutTitle ? '-' + clean(cutTitle, 48) : '';
  return prefix + base + cut + (ratio === '9:16' ? '（竖屏）' : '') + '.mp4';
}

/** 发布时才独占默认文件名。原子创建撞名后重试，同一作品并发导出也不会覆盖。 */
export function publishUnique(target: string, create: (path: string) => void) {
  const ext = extname(target);
  const stem = target.slice(0, -ext.length);
  for (let i = 1; ; i++) {
    const suffix = ext === '.mp4' ? ' (' + i + ')' : '-' + i;
    const path = i === 1 ? target : stem + suffix + ext;
    try {
      create(path);
      return path;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
    }
  }
}

/** 只接受宿主生成的后缀。回执返回实际发布的相对路径。 */
export function writePublishFile(options: WritePublishFileOptions): string {
  const { directory, title, suffix, extension, content } = options;
  mkdirSync(workPath(directory, 'exports'), { recursive: true });
  const target = 'exports/' + safeExportTitle(title) + '-' + suffix + '.' + extension;
  return publishUnique(target, (path) => createFileAtomic(workPath(directory, path), content));
}
