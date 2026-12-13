import type { AspectRatio } from '@linetest/contracts';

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
