import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, rm, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { SafeHttpsUrlSchema } from '@linetest/contracts';

/** 进度包含已保存的断点字节，速度只计算本次实际接收量。 */
export interface DownloadProgress {
  receivedBytes: number;
  totalBytes?: number;
  mirrorIndex: number;
  speedBytesPerSec: number;
}

/** 调用方授权目标目录并保证各镜像对应同一文件。取消时可显式丢弃断点。 */
export interface DownloadFileOptions {
  mirrors: readonly string[];
  destinationPath: string;
  expectedSha256?: string;
  expectedSizeBytes?: number;
  maxBytes?: number;
  signal?: AbortSignal;
  preservePartOnAbort?: boolean;
  fetch?: typeof fetch;
  onProgress?: (progress: DownloadProgress) => void;
}

const activeDownloads = new Set<string>();
const defaultLimit = 8 * 1024 ** 3;
class DownloadError extends Error {}
// 仅网络与源站响应问题允许换源。文件错误、取消或哈希不符必须结束本次任务。
class MirrorError extends DownloadError {}
class HashMismatch extends DownloadError {}

function validate(options: DownloadFileOptions) {
  const { mirrors, expectedSha256, expectedSizeBytes, maxBytes = defaultLimit } = options;
  if (['', '.', '..'].includes(basename(options.destinationPath).trim()))
    throw new DownloadError('请指定下载文件名');
  if (!mirrors.length || mirrors.some((url) => !SafeHttpsUrlSchema.safeParse(url).success))
    throw new DownloadError('请提供不含账号或密码的 HTTPS 镜像地址');
  if (expectedSha256 !== undefined && !/^[a-f0-9]{64}$/.test(expectedSha256))
    throw new DownloadError('预期 SHA-256 格式无效');
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new DownloadError('下载大小上限无效');
  if (
    expectedSizeBytes !== undefined &&
    (!Number.isSafeInteger(expectedSizeBytes) ||
      expectedSizeBytes <= 0 ||
      expectedSizeBytes > maxBytes)
  )
    throw new DownloadError('预期文件大小无效或超过下载上限');
}

async function request(url: string, offset: number, options: DownloadFileOptions) {
  const headers = new Headers({ 'Accept-Encoding': 'identity' });
  if (offset > 0) headers.set('Range', 'bytes=' + offset + '-');
  const fetchImpl = options.fetch ?? globalThis.fetch;
  for (let redirects = 0; ; redirects++) {
    options.signal?.throwIfAborted();
    let response: Response;
    try {
      response = await fetchImpl(url, {
        redirect: 'manual',
        headers,
        signal: options.signal ?? null,
      });
    } catch {
      throw new MirrorError('无法连接下载镜像');
    }
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    // 重定向前释放上个请求，按当前地址解析相对链接，每一跳都重新检查协议和凭据。
    await response.body?.cancel().catch(() => {});
    if (redirects >= 5) throw new MirrorError('下载重定向次数过多');
    const location = response.headers.get('location');
    const target = location && URL.parse(location, url);
    if (!target || !SafeHttpsUrlSchema.safeParse(target.href).success)
      throw new MirrorError('下载重定向地址不安全');
    url = target.href;
  }
}

function contentLength(response: Response) {
  const size = response.headers.get('content-length');
  if (size === null) return undefined;
  if (!/^\d+$/.test(size) || !Number.isSafeInteger(Number(size)))
    throw new MirrorError('下载响应长度无效');
  return Number(size);
}

/** 开放尾区间必须覆盖到文件末尾，不能把不完整的 206 当作整个模型发布。 */
function responseSize(response: Response, offset: number, expected?: number) {
  const encoding = response.headers.get('content-encoding');
  if (encoding && encoding.toLowerCase() !== 'identity')
    throw new MirrorError('下载响应编码不支持按字节续传');
  const length = contentLength(response);
  if (response.status === 200) return length ?? expected;
  const range = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(response.headers.get('content-range') ?? '');
  if (!range || Number(range[1]) !== offset) return 'restart';
  const end = Number(range[2]);
  const total = range[3] === '*' ? expected : Number(range[3]);
  if (
    !total ||
    !Number.isSafeInteger(total) ||
    end < offset ||
    end !== total - 1 ||
    (length !== undefined && length !== total - offset)
  )
    throw new MirrorError('下载续传范围不完整');
  return total;
}

async function writeChunk(file: FileHandle, chunk: Uint8Array, offset: number) {
  let written = 0;
  while (written < chunk.length) {
    const { bytesWritten } = await file.write(
      chunk,
      written,
      chunk.length - written,
      offset + written,
    );
    if (!bytesWritten) throw new DownloadError('无法写入下载文件');
    written += bytesWritten;
  }
}

interface Transfer {
  file: FileHandle;
  options: DownloadFileOptions;
  mirrorIndex: number;
}

/** 即使注入的响应未绑定 signal，暂停也必须唤醒正在等待数据的读取。 */
async function* chunks(body: NonNullable<Response['body']>, signal?: AbortSignal) {
  const reader = body.getReader();
  const abort = () => void reader.cancel().catch(() => {});
  signal?.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      signal?.throwIfAborted();
      const chunk = await reader.read().catch(() => {
        throw new MirrorError('下载连接中断');
      });
      signal?.throwIfAborted();
      if (chunk.done) break;
      yield chunk.value;
    }
  } finally {
    signal?.removeEventListener('abort', abort);
    reader.releaseLock();
  }
}

async function receive(
  { file, options, mirrorIndex }: Transfer,
  response: Response,
  offset: number,
  total: number | undefined,
) {
  const { signal, maxBytes = defaultLimit } = options;
  if (!response.body) throw new MirrorError('下载响应为空');
  // 源站忽略 Range 时必须先截断，短文件也不能留下旧尾部。
  if (offset === 0) await file.truncate(0);
  let received = offset;
  const start = performance.now();
  for await (const chunk of chunks(response.body, signal)) {
    const next = received + chunk.byteLength;
    if (next > maxBytes) throw new MirrorError('文件超过下载上限');
    if (total !== undefined && next > total) throw new MirrorError('下载文件超出预期大小');
    await writeChunk(file, chunk, received);
    received = next;
    options.onProgress?.({
      receivedBytes: received,
      ...(total !== undefined && { totalBytes: total }),
      mirrorIndex,
      speedBytesPerSec: Math.round(
        (1000 * (received - offset)) / Math.max(1, performance.now() - start),
      ),
    });
  }
  if (!received || (total !== undefined && received !== total))
    throw new MirrorError('下载文件大小不完整');
  return received;
}

/** 416 只说明请求越界，必须有可信的完整长度才可跳过传输。 */
function completedPart({ options, mirrorIndex }: Transfer, response: Response, offset: number) {
  const match = /^bytes \*\/(\d+)$/i.exec(response.headers.get('content-range') ?? '');
  if (!offset || offset !== (options.expectedSizeBytes ?? Number(match?.[1]))) return;
  options.onProgress?.({
    receivedBytes: offset,
    totalBytes: offset,
    mirrorIndex,
    speedBytesPerSec: 0,
  });
  return offset;
}

/** 返回本次完整的文件字节数，无法确认断点有效时要求调用方重下。 */
async function consumeResponse(transfer: Transfer, response: Response, offset: number) {
  const { expectedSizeBytes, maxBytes = defaultLimit } = transfer.options;
  if (response.status === 416) return completedPart(transfer, response, offset);
  if (response.status !== 206 && response.status !== 200)
    throw new MirrorError('下载镜像返回 HTTP ' + response.status);
  const total = responseSize(response, offset, expectedSizeBytes);
  if (total === 'restart') return;
  if (total !== undefined && total > maxBytes) throw new MirrorError('文件超过下载上限');
  if (expectedSizeBytes !== undefined && total !== expectedSizeBytes)
    throw new MirrorError('下载文件大小与预期不符');
  return receive(transfer, response, response.status === 200 ? 0 : offset, total);
}

async function fromMirror(url: string, transfer: Transfer) {
  const { file, options } = transfer;
  const { expectedSizeBytes, maxBytes = defaultLimit } = options;
  let offset = (await file.stat()).size;
  if (offset > (expectedSizeBytes ?? maxBytes)) {
    await file.truncate(0);
    offset = 0;
  }
  for (;;) {
    const response = await request(url, offset, options);
    try {
      options.signal?.throwIfAborted();
      const received = await consumeResponse(transfer, response, offset);
      if (received !== undefined) return received;
    } finally {
      // 状态码错误、断点不符、超限和提前退出均须释放响应体。
      await response.body?.cancel().catch(() => {});
    }
    // 416 无完整证据或 206 起点错误时只从零重试一次。
    if (!offset) throw new MirrorError('下载镜像返回无效字节范围');
    await file.truncate(0);
    offset = 0;
  }
}

async function transferFile(file: FileHandle, options: DownloadFileOptions) {
  for (const [mirrorIndex, url] of options.mirrors.entries()) {
    try {
      return await fromMirror(url, { file, options, mirrorIndex });
    } catch (error) {
      options.signal?.throwIfAborted();
      if (!(error instanceof MirrorError)) throw error;
      if (mirrorIndex === options.mirrors.length - 1)
        throw new DownloadError('所有镜像均下载失败：' + error.message);
    }
  }
}

/** 不复用网络流的散列，必须从磁盘第 0 字节校验，覆盖暂停前和切换镜像前的内容。 */
async function verify(file: FileHandle, options: DownloadFileOptions) {
  if (!options.expectedSha256) return;
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(256 * 1024);
  let position = 0;
  for (;;) {
    options.signal?.throwIfAborted();
    const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
    if (!bytesRead) break;
    hash.update(buffer.subarray(0, bytesRead));
    position += bytesRead;
  }
  if (hash.digest('hex') !== options.expectedSha256)
    throw new HashMismatch('下载文件 SHA-256 校验失败');
}

async function writePart(part: string, options: DownloadFileOptions) {
  options.signal?.throwIfAborted();
  // 绝不通过已有的符号链接或硬链接改写其他文件。
  const flags = constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const file = await open(part, flags, 0o600);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || (await lstat(part)).isSymbolicLink())
      throw new DownloadError('下载临时文件不安全');
    const received = await transferFile(file, options);
    await verify(file, options);
    await file.sync();
    const current = await lstat(part);
    if (current.size !== received) throw new DownloadError('下载临时文件大小已改变');
    if (current.dev !== info.dev || current.ino !== info.ino || current.nlink !== 1)
      throw new DownloadError('下载临时文件已被替换');
  } finally {
    await file.close();
  }
}

async function publish(options: DownloadFileOptions) {
  const path = resolve(options.destinationPath);
  await mkdir(dirname(path), { recursive: true });
  const destination = join(await realpath(dirname(path)), basename(path));
  const part = destination + '.part';
  // 主进程是唯一下载写入方，按真实父目录互斥，退出后仍可直接使用断点。
  const key = process.platform === 'linux' ? part : part.toLowerCase();
  if (activeDownloads.has(key)) throw new DownloadError('目标文件正在下载');
  activeDownloads.add(key);
  try {
    await writePart(part, options);
    options.signal?.throwIfAborted();
    // 临时文件与目标同目录，校验、刷新并关闭句柄后仅以 rename 提交。
    await rename(part, destination);
  } catch (error) {
    if (
      error instanceof HashMismatch ||
      (options.signal?.aborted && options.preservePartOnAbort === false)
    )
      await rm(part, { force: true });
    throw error;
  } finally {
    activeDownloads.delete(key);
  }
}

/** 下载到已授权目录。外部异常、地址和中止原因不得进入日志或工作台快照。 */
export async function downloadFileResumable(input: DownloadFileOptions): Promise<void> {
  const options = { ...input, mirrors: [...input.mirrors] };
  validate(options);
  try {
    await publish(options);
  } catch (error) {
    if (options.signal?.aborted) throw new DOMException('下载已中止', 'AbortError');
    if (error instanceof DownloadError) throw error;
    throw new DownloadError('无法保存下载文件，请检查目录权限和磁盘空间');
  }
}
