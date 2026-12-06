/** 只有可辨认的配置横幅能放行；含 GPL 或 nonfree 的构建在启动任何编解码进程前即拒绝。 */
export function verifyFfmpegLicenseBanner(
  versionText: string,
  binary: 'ffmpeg' | 'ffprobe' = 'ffmpeg',
): void {
  if (/--enable-(?:gpl|nonfree)\b/i.test(versionText))
    throw new Error('FFmpeg 许可证不合规：请使用未启用 GPL / nonfree 的 LGPL 构建');
  if (
    !new RegExp('^' + binary + ' version\\s', 'im').test(versionText) ||
    !/^\s*configuration:/im.test(versionText)
  )
    throw new Error('无法确认 FFmpeg 的构建配置及许可证');
}
