import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { TICKS_PER_SECOND } from '@linetest/contracts';

/** RIFF 块可带任意扩展及奇数字节填充。扫描头部时跳过样本，避免为大文件分配内存。 */
function waveInfo(length: number, read: (offset: number, length: number) => Buffer) {
  const header = read(0, 12);
  if (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE')
    throw new Error('无效的 RIFF/WAVE 文件');
  const limit = header.readUInt32LE(4) + 8;
  if (limit > length) throw new Error('WAV 文件不完整');
  let format:
    | { tag: number; channels: number; sampleRate: number; blockAlign: number; bits: number }
    | undefined;
  let data: { offset: number; size: number } | undefined;
  for (let offset = 12; offset + 8 <= limit;) {
    const chunk = read(offset, 8);
    const id = chunk.toString('ascii', 0, 4);
    const size = chunk.readUInt32LE(4);
    offset += 8;
    if (offset + size > limit) throw new Error('WAV 数据块不完整');
    if (id === 'fmt ' && size >= 16) {
      const fmt = read(offset, Math.min(40, size));
      const tag = fmt.readUInt16LE(0);
      format = {
        tag: tag === 0xfffe && fmt.length >= 40 ? fmt.readUInt16LE(24) : tag,
        channels: fmt.readUInt16LE(2),
        sampleRate: fmt.readUInt32LE(4),
        blockAlign: fmt.readUInt16LE(12),
        bits: fmt.readUInt16LE(14),
      };
    } else if (id === 'data') data = { offset, size };
    if (format && data) break;
    offset += size + (size % 2);
  }
  if (
    !format ||
    !data?.size ||
    ![1, 3].includes(format.tag) ||
    !format.channels ||
    !format.bits ||
    !format.sampleRate ||
    format.blockAlign !== format.channels * Math.ceil(format.bits / 8) ||
    data.size % format.blockAlign !== 0
  )
    throw new Error('WAV 缺少完整的 PCM 样本');
  const frames = data.size / format.blockAlign;
  return {
    ...format,
    ...data,
    frames,
    durationTicks: Math.max(1, Math.round((frames * TICKS_PER_SECOND) / format.sampleRate)),
  };
}

/** 仅解析未压缩音频的采样帧时长，压缩 WAV 留给媒体探测器。 */
export function wavFileDuration(path: string) {
  const fd = openSync(path, 'r');
  try {
    return waveInfo(fstatSync(fd).size, (offset, size) => {
      const bytes = Buffer.alloc(size);
      if (readSync(fd, bytes, 0, size, offset) !== size) throw new Error('WAV 文件不完整');
      return bytes;
    }).durationTicks;
  } finally {
    closeSync(fd);
  }
}

/** 逐句 WAV 拼接只接受同一 PCM 格式，保留每句精确的采样帧边界。 */
export function narrationPcm(bytes: Buffer) {
  const info = waveInfo(bytes.length, (offset, size) => bytes.subarray(offset, offset + size));
  if (info.tag !== 1 || info.bits !== 16) throw new Error('配音必须是 16 位 PCM WAV');
  return { ...info, samples: bytes.subarray(info.offset, info.offset + info.size) };
}

/** 归档使用标准 PCM RIFF 头，多个逐句文件的容器头不会混入样本。 */
export function joinNarrationPcm(parts: ReturnType<typeof narrationPcm>[]) {
  const first = parts[0];
  if (
    !first ||
    parts.some((part) => part.sampleRate !== first.sampleRate || part.channels !== first.channels)
  )
    throw new Error('逐句配音的采样率或声道不一致');
  const size = parts.reduce((total, part) => total + part.samples.length, 0);
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(36 + size, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(first.channels, 22);
  header.writeUInt32LE(first.sampleRate, 24);
  header.writeUInt32LE(first.sampleRate * first.blockAlign, 28);
  header.writeUInt16LE(first.blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(size, 40);
  return Buffer.concat([header, ...parts.map((part) => part.samples)]);
}
