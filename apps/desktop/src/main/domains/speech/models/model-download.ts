import { createHash } from 'node:crypto';
import { constants, createReadStream, lstatSync, renameSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  InstalledLocalModelSchema,
  type LocalModelDownloadTask,
  type LocalModelSourceFile,
  type RecommendedLocalModel,
} from '@linetest/contracts';
import { writeFileAtomic } from '../../../infra/atomic-fs.js';
import { downloadFileResumable } from '../../../infra/download/index.js';
import { extractModelArchive } from './archive-extract.js';
import { detectLocalModel } from './model-detector.js';
import { libraryPath, manifest, treeSize } from './model-store.js';

interface Job {
  root: string;
  model: RecommendedLocalModel;
  fetch: typeof fetch;
  signal: AbortSignal;
  update: (progress: Partial<LocalModelDownloadTask>) => void;
}

/** 断点和已完成分片不进入安装目录；清理前同样要重新确认目录没有被换成链接。 */
export function downloadPath(root: string, id: string) {
  return libraryPath(root, '.download-' + id);
}

async function reusable(path: string, file: LocalModelSourceFile, signal: AbortSignal) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.nlink !== 1 || stat.size !== file.sizeBytes || !file.sha256)
    return false;
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path, { signal })) hash.update(bytes);
  return hash.digest('hex') === file.sha256;
}

async function transfer(job: Job, cache: string) {
  let completed = 0;
  for (const file of job.model.files) {
    job.signal.throwIfAborted();
    const path = libraryPath(cache, file.relativePath);
    if (!(await reusable(path, file, job.signal))) {
      await downloadFileResumable({
        destinationPath: path,
        mirrors: file.mirrors,
        signal: job.signal,
        fetch: job.fetch,
        ...(file.sizeBytes && { expectedSizeBytes: file.sizeBytes }),
        ...(file.sha256 && { expectedSha256: file.sha256 }),
        onProgress: ({ receivedBytes, mirrorIndex, speedBytesPerSec }) =>
          job.update({
            status: 'downloading',
            receivedBytes: completed + receivedBytes,
            mirrorIndex,
            speedBytesPerSec,
          }),
      });
    }
    completed += lstatSync(path).size;
    job.update({ receivedBytes: completed });
  }
  job.update({ totalBytes: completed, speedBytesPerSec: 0 });
}

async function populate(job: Job, cache: string, destination: string) {
  await mkdir(destination);
  for (const file of job.model.files) {
    job.signal.throwIfAborted();
    const source = libraryPath(cache, file.relativePath);
    if (file.archiveFormat === 'none') {
      const path = libraryPath(destination, file.relativePath);
      await mkdir(dirname(path), { recursive: true });
      await copyFile(source, path, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
      continue;
    }
    job.update({ status: 'extracting' });
    const extracted = join(dirname(destination), 'unpacked');
    await extractModelArchive(source, extracted, file.archiveFormat, { signal: job.signal });
    for (const name of await readdir(extracted)) {
      const path = libraryPath(destination, name);
      if (lstatSync(path, { throwIfNoEntry: false })) throw new Error('模型文件名冲突');
      await rename(join(extracted, name), path);
    }
    await rm(extracted, { recursive: true });
  }
}

/** 元数据、解包内容和附属文件先在同卷临时目录拼齐。提交点之后才允许清理断点。 */
export async function installDownload(job: Job) {
  const { model, root, signal } = job;
  const cache = downloadPath(root, model.id);
  await mkdir(cache, { recursive: true });
  job.update({ status: 'downloading' });
  await transfer(job, cache);
  const staging = await mkdtemp(join(root, '.install-'));
  const directory = join(staging, model.id);
  try {
    await populate(job, cache, directory);
    job.update({ status: 'verifying' });
    const found = detectLocalModel(directory, model.capability);
    if (
      found.settings.architecture !== model.architecture ||
      found.supportsCloning !== model.supportsCloning
    )
      throw new Error('模型架构不匹配');
    const installed = InstalledLocalModelSchema.parse({
      id: model.id,
      directoryName: model.id,
      name: model.name,
      capability: model.capability,
      architecture: model.architecture,
      supportsCloning: model.supportsCloning,
      speakers: model.speakers,
      source: 'downloaded',
      sizeBytes: await treeSize(directory),
      verified: true,
      installedAt: new Date().toISOString(),
    });
    signal.throwIfAborted();
    const target = libraryPath(root, model.id);
    if (
      lstatSync(target, { throwIfNoEntry: false }) ||
      lstatSync(join(directory, manifest), { throwIfNoEntry: false })
    )
      throw new Error('模型目录或清单已存在');
    writeFileAtomic(join(directory, manifest), JSON.stringify(installed));
    renameSync(directory, target);
    job.update({ status: 'completed' });
    // 清理失败不能把已发布的安装回报为失败。
    await rm(cache, { recursive: true, force: true }).catch(() => {});
    return installed;
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}
