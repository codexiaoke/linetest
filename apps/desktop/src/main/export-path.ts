/** 用户标题仅参与文件名，不得解释为目录。限制长度以容纳导出序号和后缀。 */
export function safeExportTitle(workTitle: string) {
  return [...workTitle.replace(/[^\p{L}\p{N} _-]/gu, '_').trim()].slice(0, 40).join('') || '作品';
}
