import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { fixtureLink } from '../../domains/__tests__/fixture-link.js';
import { AcpPolicy } from '../../infra/acp-policy.js';
import { compactContent } from '../runtime/tool-content.js';
import { modeFixture, mcpApproval } from './acp-test-harness.js';
import { openWork, png } from './director-tools-harness.js';

const referenceDir = 'assets/参考图';

it('内置导演只保留大纲参考路径，密钥、其他字段和插件伪造的同名字段仍脱敏', () => {
  const path = '/Users/示例/作品/assets/参考图';
  const referenceFolder = { folderId: 'work_references', path };
  const value = { outline: { referenceFolder, other: { path } } };
  const clean = (text: string) => text.replace('示例', '[已隐藏]');
  const [block] = compactContent(value, clean, true);
  assert(block?.type === 'text');
  expect(JSON.parse(block.text)).toMatchObject({
    outline: { referenceFolder: { path: clean(path) }, other: { path: '参考图' } },
  });
  expect(JSON.stringify(compactContent(value, clean))).not.toContain('/Users/');
});

it('首次取素材大纲时才创建参考图目录，自动授权且沿用本地导入、归档和去重', async () => {
  const f = await openWork();
  const path = join(realpathSync.native(f.directory), referenceDir);
  expect(existsSync(path)).toBe(false);
  await f.call('inspect_work', { includeAssets: false });
  expect(existsSync(path)).toBe(false);
  const { referenceFolder } = await f.outline();
  assert(referenceFolder);
  expect(referenceFolder).toEqual({ folderId: 'work_references', path });
  writeFileSync(join(referenceFolder.path, '主页.png'), png);
  const { folderId } = referenceFolder;
  const input = { importFrom: { source: 'local', folderId, relativePath: '主页.png' } };
  expect((await f.outline()).inventory?.authorizedFolders).toEqual([
    {
      id: folderId,
      name: '参考图',
      files: [{ path: '主页.png', kind: 'image', sizeBytes: png.length }],
    },
  ]);
  const location = { kind: 'archived', path: referenceDir + '/主页.png' };
  expect(await f.call('inspect_media', input)).toMatchObject({
    kind: 'image',
    path: location.path,
    deduplicated: false,
  });
  expect(await f.call('inspect_media', input)).toMatchObject({ deduplicated: true });
  expect(f.work().assets).toMatchObject([{ location }]);
  expect(f.work().tracks.flatMap((track) => track.clips)).toEqual([]);
  expect(f.host.getSnapshot().authorizedFolders).toEqual([]);
  expect(existsSync(join(f.directory, '.linetest/authorized-folders.json'))).toBe(false);
});

it('拒绝目录穿越、文件和目录链接、硬链接、非媒体及目录替换，保留其余大纲', async () => {
  const f = await openWork();
  const { referenceFolder } = await f.outline();
  assert(referenceFolder);
  const { path, folderId } = referenceFolder;
  const outside = join(f.root, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, '图.png'), png);
  writeFileSync(join(f.directory, 'assets/图.png'), png);
  writeFileSync(join(path, '笔记.txt'), '不可读');
  writeFileSync(join(path, '音频.mp3'), '音频');
  mkdirSync(join(path, '目录.png'));
  fixtureLink(join(outside, '图.png'), join(path, '链接.png'));
  fixtureLink(outside, join(path, '外部'), 'dir');
  linkSync(join(outside, '图.png'), join(path, '硬链接.png'));
  const importFile = (relativePath: string) =>
    f.call('inspect_media', { importFrom: { source: 'local', folderId, relativePath } });
  for (const file of [
    '../图.png',
    '..\\图.png',
    '目录.png',
    '链接.png',
    '硬链接.png',
    '外部/图.png',
    '笔记.txt',
    '音频.mp3',
  ]) {
    await expect(importFile(file)).rejects.toThrow();
  }
  if (process.platform !== 'win32') {
    execFileSync('mkfifo', [join(path, '管道.png')]);
    await expect(importFile('管道.png')).rejects.toThrow();
  }
  expect((await f.outline()).inventory?.authorizedFolders).toMatchObject([{ files: [] }]);
  renameSync(path, join(f.directory, '原目录'));
  fixtureLink(outside, path, 'dir');
  writeFileSync(
    join(f.directory, '.linetest/authorized-folders.json'),
    JSON.stringify({ folders: [{ id: folderId, name: '冒名目录', path: outside }] }),
  );
  expect((await f.outline()).referenceFolder).toBeUndefined();
  await expect(importFile('图.png')).rejects.toThrow();
  expect(f.work().assets).toEqual([]);
});

it('参考图沿用每个目录 6 层和 1000 个文件的扫描上限', async () => {
  const f = await openWork();
  const { referenceFolder } = await f.outline();
  assert(referenceFolder);
  const { path } = referenceFolder;
  mkdirSync(join(path, '1/2/3/4/5/6/7'), { recursive: true });
  writeFileSync(join(path, '1/2/3/4/5/6/7/更深.png'), png);
  for (let i = 0; i < 1000; i++) writeFileSync(join(path, i + '.png'), png);
  const scan = async () => (await f.outline()).inventory?.authorizedFolders?.[0];
  expect(await scan()).not.toHaveProperty('truncated');
  writeFileSync(join(path, '1/2/3/4/5/6/图.png'), png);
  const limited = await scan();
  expect(limited?.files).toHaveLength(1000);
  expect(limited?.truncated).toBe(true);
});

it('ACP 原生编辑只准新增参考媒体，不混入画面暂存，不放行链接和混合越界请求', async () => {
  const f = modeFixture('other');
  const host = f.start();
  await host.dispatch(f.create);
  const work = f.create.directory;
  const dir = join(work, referenceDir);
  mkdirSync(dir);
  const policy = new AcpPolicy(work, [], f.config.path);
  const permission = (...names: string[]) =>
    policy.permission({
      toolCallId: 'reference',
      kind: 'edit',
      locations: names.map((path) => ({ path })),
    });
  const target = join(dir, '截图.png');
  const video = join(dir, '页面.webm');
  expect(permission(target, video)).toEqual({ decision: 'allow', staging: [] });
  expect(permission(target, join(work, 'linetest.json')).decision).toBe('deny');
  fixtureLink(f.config.configDir, join(dir, '跳转'), 'dir');
  for (const file of [
    'assets/其他.png',
    'assets/参考图旁/图.png',
    'assets/参考图/../图.png',
    'assets/参考图/跳转/图.png',
    'assets/参考图/记录.json',
    'assets/参考图/声音.wav',
    'assets/参考图/.隐藏.png',
    'assets/参考图/api-key.jpg',
  ])
    expect(permission(file).decision).toBe('deny');
  writeFileSync(target, png);
  expect(permission(target).decision).toBe('deny');
  expect(policy.file('read', target)).toBe(target);
  const hidden = join(dir, 'api-key.jpg');
  writeFileSync(hidden, png);
  expect(policy.decide('read', hidden)).toBe('deny');
  fixtureLink(target, join(dir, '替身.png'));
  expect(policy.decide('read', join(dir, '替身.png'))).toBe('deny');
  expect(
    await mcpApproval(host, f.calls, {
      updates: [],
      kind: 'edit',
      rawInput: { path: referenceDir + '/新图.jpg' },
    }),
  ).toMatchObject({ card: false, reply: 'reply:allow_once' });
});

it('ACP 文件代理解码参考图和视频，拒绝伪装文本、覆盖与其他作品路径', async () => {
  const f = modeFixture('other');
  const host = f.start();
  await host.dispatch(f.create);
  const write = async (path: string, bytes: Buffer) => {
    await host.dispatch({
      type: 'send_prompt',
      text: '写文件 ' + JSON.stringify({ path, content: bytes.toString('base64') }),
    });
    return f.calls().at(-1);
  };
  const image = referenceDir + '/示例.png';
  const video = referenceDir + '/录屏.mp4';
  const mp4 = Buffer.from('0000ftypisom0000');
  expect(await write(image, png)).toBe('written');
  expect(await write(video, mp4)).toBe('written');
  expect(await write(image, png)).toBe('denied');
  expect(await write(referenceDir + '/伪装.png', Buffer.from('script'))).toBe('denied');
  expect(await write(referenceDir + '/假视频.mp4', png)).toBe('denied');
  expect(await write('assets/其他.png', png)).toBe('denied');
  expect(readFileSync(join(f.create.directory, image))).toEqual(png);
  expect(readFileSync(join(f.create.directory, video))).toEqual(mp4);
  expect(host.getSnapshot().authorizedFolders).toEqual([]);
});
