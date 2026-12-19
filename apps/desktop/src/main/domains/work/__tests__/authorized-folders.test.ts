import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { fixtureLink } from '../../__tests__/fixture-link.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  addAuthorizedFolder,
  listAuthorizedFolders,
  readLocalDocumentFile,
  removeAuthorizedFolder,
  resolveAuthorizedFile,
  scanAuthorizedFolder,
} from '../cards/authorized-folders.js';

const dirs: string[] = [];

function makeTempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('authorized-folders', () => {
  it('添加、去重、扫描媒体与文稿，并拒绝路径穿越与软链越界', () => {
    const workDir = makeTempDir('linetest-work-');
    const mediaDir = makeTempDir('linetest-media-');
    const outsideDir = makeTempDir('linetest-outside-');

    mkdirSync(join(mediaDir, 'Day1'), { recursive: true });
    writeFileSync(join(mediaDir, 'Day1', 'sunset.mp4'), 'fake-mp4');
    writeFileSync(join(mediaDir, 'script.md'), '# 脚本文稿\n第一幕开场');
    writeFileSync(join(mediaDir, '.hidden.mp4'), 'ignore-me');
    writeFileSync(join(outsideDir, 'secret.txt'), 'secret');
    fixtureLink(join(outsideDir, 'secret.txt'), join(mediaDir, 'escape.txt'));

    const first = addAuthorizedFolder(workDir, mediaDir);
    const second = addAuthorizedFolder(workDir, mediaDir);
    expect(second.id).toBe(first.id);

    const listed = listAuthorizedFolders(workDir);
    expect(listed).toHaveLength(1);

    const scanned = scanAuthorizedFolder(first);
    expect(scanned.mediaCount).toBe(1);
    expect(scanned.docCount).toBe(1);
    expect(scanned.files.map((f) => `${f.kind}:${f.path}`)).toEqual([
      'video:Day1/sunset.mp4',
      'document:script.md',
    ]);

    const resolvedDoc = resolveAuthorizedFile(workDir, first.id, 'script.md');
    expect(readLocalDocumentFile(resolvedDoc.absolutePath).text).toContain('第一幕开场');

    expect(() => resolveAuthorizedFile(workDir, first.id, '../outside/secret.txt')).toThrow(
      /不合法/,
    );
    expect(() => resolveAuthorizedFile(workDir, first.id, 'escape.txt')).toThrow(/超出已授权目录/);

    expect(removeAuthorizedFolder(workDir, first.id)).toBe(true);
    expect(listAuthorizedFolders(workDir)).toHaveLength(0);
  });

  it('同时暴露已配置的全局本地素材库，且不与作品授权目录重复', () => {
    const workDir = makeTempDir('linetest-work-');
    const globalLib = makeTempDir('linetest-lib-');
    writeFileSync(join(globalLib, 'intro.png'), 'png-bytes');

    const listed = listAuthorizedFolders(workDir, globalLib);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.id).toBe('local_media_library');
    expect(listed[0]?.source).toBe('library');

    addAuthorizedFolder(workDir, globalLib);
    const deduped = listAuthorizedFolders(workDir, globalLib);
    expect(deduped).toHaveLength(1);
    expect(deduped[0]?.source).toBe('work');
  });
});
