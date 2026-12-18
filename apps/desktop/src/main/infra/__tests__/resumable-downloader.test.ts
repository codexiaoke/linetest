import { createHash } from 'node:crypto';
import { existsSync, readFileSync, truncateSync } from 'node:fs';
import { link, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { fixtureLink } from '../../domains/__tests__/fixture-link.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  downloadFileResumable,
  type DownloadFileOptions,
  type DownloadProgress,
} from '../download/index.js';

const primary = 'https://first.test/model?token=private';
const backup = 'https://backup.test/model';
const fetchMock = vi.fn<typeof fetch>();
let directory: string;
let destinationPath: string;
let part: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'linetest-download-'));
  destinationPath = join(directory, 'model.bin');
  part = destinationPath + '.part';
  fetchMock.mockReset();
});
afterEach(async () => {
  await rm(directory, { force: true, recursive: true });
});

function download(overrides: Partial<DownloadFileOptions> = {}) {
  return downloadFileResumable({
    mirrors: [primary],
    destinationPath,
    fetch: fetchMock,
    ...overrides,
  });
}

function sha256(bytes: string | Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

function rangeAt(index: number) {
  return new Headers(fetchMock.mock.calls[index]?.[1]?.headers).get('range');
}

function partial(body: string, range: string) {
  return new Response(body, { status: 206, headers: { 'Content-Range': 'bytes ' + range } });
}

function redirect(location: string) {
  return new Response('redirect', { status: 302, headers: { Location: location } });
}

function streaming(cancel: () => void) {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.from('abc'));
      },
      cancel,
    }),
  );
}

it('创建父目录，分块校验整个文件，提交前仅同目录临时文件可见', async () => {
  const bytes = Buffer.alloc(700_001, 42);
  const target = join(directory, 'models', 'weights.bin');
  const progress: DownloadProgress[] = [];
  const response = new Response(bytes, { headers: { 'Content-Length': String(bytes.length) } });
  fetchMock.mockResolvedValueOnce(response);
  await download({
    destinationPath: target,
    expectedSizeBytes: bytes.length,
    expectedSha256: sha256(bytes),
    onProgress(value) {
      expect(existsSync(target)).toBe(false);
      expect(existsSync(target + '.part')).toBe(true);
      progress.push(value);
    },
  });
  expect(response.body?.locked).toBe(false);
  expect(rangeAt(0)).toBeNull();
  expect(progress.at(-1)).toMatchObject({
    receivedBytes: bytes.length,
    totalBytes: bytes.length,
    mirrorIndex: 0,
  });
  expect(Number.isSafeInteger(progress.at(-1)?.speedBytesPerSec)).toBe(true);
  expect(await readFile(target)).toEqual(bytes);
  expect(await readdir(join(directory, 'models'))).toEqual(['weights.bin']);
});

it('暂停保留已写字节，下一次发 Range 并从零校验拼合后的内容，旧目标仅在成功时替换', async () => {
  await writeFile(destinationPath, 'old');
  const controller = new AbortController();
  const cancel = vi.fn();
  const response = streaming(cancel);
  fetchMock.mockResolvedValueOnce(response).mockResolvedValueOnce(partial('def', '3-5/6'));
  await expect(
    download({
      expectedSha256: sha256('abcdef'),
      signal: controller.signal,
      preservePartOnAbort: true,
      onProgress: () => controller.abort(),
    }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(cancel).toHaveBeenCalledOnce();
  expect(response.body?.locked).toBe(false);
  expect(await readFile(part, 'utf8')).toBe('abc');
  expect(await readFile(destinationPath, 'utf8')).toBe('old');
  const progress = vi.fn();
  await download({
    expectedSha256: sha256('abcdef'),
    onProgress(value) {
      expect(readFileSync(destinationPath, 'utf8')).toBe('old');
      progress(value);
    },
  });
  expect(rangeAt(1)).toBe('bytes=3-');
  expect(progress).toHaveBeenCalledWith(
    expect.objectContaining({ receivedBytes: 6, totalBytes: 6 }),
  );
  expect(await readFile(destinationPath, 'utf8')).toBe('abcdef');
  expect(existsSync(part)).toBe(false);
});

it('源站忽略 Range 返回 200 时覆写并截掉较长的旧尾部', async () => {
  await writeFile(part, 'outdated');
  fetchMock.mockResolvedValueOnce(new Response('ok'));
  await download({ expectedSha256: sha256('ok') });
  expect(rangeAt(0)).toBe('bytes=8-');
  expect(await readFile(destinationPath, 'utf8')).toBe('ok');
});

it.each([206, 416])('断点与 %i 响应不符时清空后只重试一次', async (status) => {
  await writeFile(part, 'abc');
  const first =
    status === 206
      ? partial('ef', '4-5/6')
      : new Response(null, { status, headers: { 'Content-Range': 'bytes */8' } });
  fetchMock.mockResolvedValueOnce(first).mockResolvedValueOnce(new Response('xyz'));
  await download();
  expect(rangeAt(0)).toBe('bytes=3-');
  expect(rangeAt(1)).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(await readFile(destinationPath, 'utf8')).toBe('xyz');
});

it('重复无效范围不能无限重试或发布文件', async () => {
  await writeFile(part, 'abc');
  fetchMock.mockImplementation(async () => new Response(null, { status: 416 }));
  await expect(download()).rejects.toThrow('字节范围');
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(existsSync(destinationPath)).toBe(false);
});

it.each([true, false])(
  '416 可用预期大小或服务端总长确认断点完整，再校验哈希（预期大小 %s）',
  async (known) => {
    await writeFile(part, 'abc');
    fetchMock.mockResolvedValueOnce(
      new Response(null, {
        status: 416,
        headers: known ? {} : { 'Content-Range': 'bytes */3' },
      }),
    );
    await download({ ...(known && { expectedSizeBytes: 3 }), expectedSha256: sha256('abc') });
    expect(rangeAt(0)).toBe('bytes=3-');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(await readFile(destinationPath, 'utf8')).toBe('abc');
  },
);

it.each([404, 429, 503])('HTTP %i 时释放主镜像响应并切换备用镜像', async (status) => {
  const cancel = vi.fn();
  const response = streaming(cancel);
  const first = new Response(response.body, { status });
  const progress = vi.fn();
  fetchMock.mockResolvedValueOnce(first).mockResolvedValueOnce(new Response('ok'));
  await download({ mirrors: [primary, backup], onProgress: progress });
  expect(cancel).toHaveBeenCalledOnce();
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([primary, backup]);
  expect(progress).toHaveBeenCalledWith(
    expect.objectContaining({ mirrorIndex: 1, receivedBytes: 2 }),
  );
  expect(await readFile(destinationPath, 'utf8')).toBe('ok');
});

it('主镜像读取中断时备用镜像从实际已写位置继续', async () => {
  let fail: () => void = () => {};
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.from('abc'));
        fail = () => controller.error(new Error(primary));
      },
    }),
  );
  fetchMock.mockResolvedValueOnce(response).mockResolvedValueOnce(partial('def', '3-5/6'));
  await download({
    mirrors: [primary, backup],
    expectedSha256: sha256('abcdef'),
    onProgress: ({ mirrorIndex }) => {
      if (mirrorIndex === 0) fail();
    },
  });
  expect(rangeAt(1)).toBe('bytes=3-');
  expect(await readFile(destinationPath, 'utf8')).toBe('abcdef');
  expect(response.body?.locked).toBe(false);
});

it('网络异常可换源，全部失败时地址、查询串与原始错误均不回显', async () => {
  fetchMock.mockRejectedValueOnce(new Error(primary)).mockResolvedValueOnce(new Response('ok'));
  await download({ mirrors: [primary, backup] });
  expect(await readFile(destinationPath, 'utf8')).toBe('ok');
  fetchMock.mockRejectedValue(new Error(primary));
  await expect(download({ mirrors: [primary, backup] })).rejects.toMatchObject({
    message: '所有镜像均下载失败：无法连接下载镜像',
  });
  expect(await readFile(destinationPath, 'utf8')).toBe('ok');
});

it('手动跟随 HTTPS 相对与跨站重定向，完整保留断点', async () => {
  await writeFile(part, 'abc');
  fetchMock
    .mockResolvedValueOnce(redirect('/next'))
    .mockResolvedValueOnce(redirect(backup))
    .mockResolvedValueOnce(partial('def', '3-5/6'));
  await download();
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    primary,
    'https://first.test/next',
    backup,
  ]);
  for (const [index, [, init]] of fetchMock.mock.calls.entries()) {
    expect(init?.redirect).toBe('manual');
    expect(rangeAt(index)).toBe('bytes=3-');
  }
  expect(await readFile(destinationPath, 'utf8')).toBe('abcdef');
});

it.each(['http://unsafe.test/file', 'https://user:private@unsafe.test/file', '//user@unsafe.test'])(
  '拒绝不安全重定向 %s，未请求被拒绝的地址',
  async (location) => {
    fetchMock.mockResolvedValueOnce(redirect(location));
    await expect(download()).rejects.toThrow('重定向地址不安全');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(existsSync(destinationPath)).toBe(false);
  },
);

it('重定向上限为五跳，第六次重定向时切换到下一镜像', async () => {
  fetchMock.mockImplementation(async (url) =>
    String(url) === backup ? new Response('ok') : redirect('/loop'),
  );
  await download({ mirrors: [primary, backup] });
  expect(fetchMock).toHaveBeenCalledTimes(7);
  expect(fetchMock.mock.calls[6]?.[0]).toBe(backup);
});

it('请求前检查所有镜像、预期哈希与大小，拒绝越限值和明文凭据', async () => {
  for (const options of [
    { mirrors: [] },
    { destinationPath: '' },
    { mirrors: [primary, 'http://unsafe.test'] },
    { mirrors: ['https://user:private@unsafe.test'] },
    { expectedSha256: 'A'.repeat(64) },
    { maxBytes: Infinity },
    { expectedSizeBytes: -1 },
    { maxBytes: 2, expectedSizeBytes: 3 },
  ])
    await expect(download(options)).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(await readdir(directory)).toEqual([]);
});

it('流式上限在写入超额块前生效，不能凭缺失或不符的长度绕过大小校验', async () => {
  fetchMock
    .mockResolvedValueOnce(new Response('abcd'))
    .mockResolvedValueOnce(new Response('ab', { headers: { 'Content-Length': '4' } }))
    .mockResolvedValueOnce(new Response('ab'));
  await expect(download({ maxBytes: 3 })).rejects.toThrow('上限');
  expect(await readFile(part, 'utf8')).toBe('');
  await expect(download({ expectedSizeBytes: 3 })).rejects.toThrow('大小');
  await expect(download({ expectedSizeBytes: 3 })).rejects.toThrow('大小');
  expect(existsSync(destinationPath)).toBe(false);
});

it('未覆盖到末尾的 206 或少于声明长度的流均不能发布', async () => {
  await writeFile(part, 'abc');
  fetchMock
    .mockResolvedValueOnce(partial('de', '3-4/6'))
    .mockResolvedValueOnce(partial('d', '3-5/6'));
  await expect(download()).rejects.toThrow('范围');
  await expect(download()).rejects.toThrow('不完整');
  expect(existsSync(destinationPath)).toBe(false);
});

it.each([200, 206, 416])(
  '即使 %i 长度完整，SHA-256 不符也必须删除损坏的断点并终止',
  async (status) => {
    if (status !== 200) await writeFile(part, status === 206 ? 'xxx' : 'xxxdef');
    const response =
      status === 206
        ? partial('def', '3-5/6')
        : new Response(status === 416 ? null : 'xxxdef', { status });
    fetchMock.mockResolvedValueOnce(response);
    await expect(
      download({
        expectedSizeBytes: 6,
        expectedSha256: sha256('abcdef'),
        mirrors: [primary, backup],
      }),
    ).rejects.toThrow('SHA-256');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(await readdir(directory)).toEqual([]);
  },
);

it('显式取消唤醒阻塞读取、释放句柄并删除断点，同路径可立即重试', async () => {
  const controller = new AbortController();
  const cancel = vi.fn();
  const response = streaming(cancel);
  fetchMock.mockResolvedValueOnce(response).mockResolvedValueOnce(new Response('next'));
  const pending = download({
    mirrors: [primary, backup],
    signal: controller.signal,
    preservePartOnAbort: false,
    onProgress: () => setImmediate(() => controller.abort(new Error(primary))),
  });
  await expect(pending).rejects.toMatchObject({ name: 'AbortError', message: '下载已中止' });
  expect(cancel).toHaveBeenCalledOnce();
  expect(response.body?.locked).toBe(false);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(await readdir(directory)).toEqual([]);
  await download();
  expect(rangeAt(1)).toBeNull();
  expect(await readFile(destinationPath, 'utf8')).toBe('next');
});

it('写入后临时文件被截断时不能只凭网络计数覆盖已有目标', async () => {
  await writeFile(destinationPath, 'old');
  fetchMock.mockResolvedValueOnce(new Response('abc'));
  await expect(
    download({ expectedSizeBytes: 3, onProgress: () => truncateSync(part, 1) }),
  ).rejects.toThrow('大小已改变');
  expect(await readFile(destinationPath, 'utf8')).toBe('old');
});

it('同一路径的并发调用不能改写或删除在途断点', async () => {
  const controller = new AbortController();
  const onProgress = vi.fn();
  fetchMock.mockResolvedValueOnce(streaming(vi.fn()));
  const pending = download({ signal: controller.signal, onProgress });
  try {
    await vi.waitFor(() => expect(onProgress).toHaveBeenCalledOnce());
    await expect(download()).rejects.toThrow('正在下载');
    expect(fetchMock).toHaveBeenCalledOnce();
  } finally {
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  }
  expect(await readFile(part, 'utf8')).toBe('abc');
});

it.each(['hard', 'symbolic'])('拒绝通过 %s 链接的临时文件覆写其他文件', async (kind) => {
  const other = join(directory, 'other');
  await writeFile(other, 'safe');
  if (kind === 'hard') await link(other, part);
  else fixtureLink(other, part);
  await expect(download()).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(await readFile(other, 'utf8')).toBe('safe');
});
