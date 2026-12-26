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
import { allowedAcpLocalPathObjects, publicToolField } from '../../../acp-bridge/tool-output.js';
import { compactContent } from '../runtime/tool-content.js';
import { directorWorkPort } from '../../workbench/director-work-port.js';
import { modeFixture, mcpApproval } from './acp-test-harness.js';
import { openWork, png } from './director-tools-harness.js';

const referenceDir = 'assets/参考图';

/** 构造 0.1 秒合法 PCM WAV 头，满足 RIFF/WAVE 魔数与探测校验。 */
function makeWav(): Buffer {
  const samples = 800;
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write('WAVEfmt ', 8, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(8000, 24);
  buf.writeUInt32LE(16000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(samples * 2, 40);
  return buf;
}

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
      path,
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

it('ACP 原生编辑允许普通读写，参考媒体不混入画面暂存，混合清单写入仍被拒绝', async () => {
  const f = modeFixture('other');
  const host = f.start();
  await host.dispatch(f.create);
  const work = f.create.directory;
  const dir = join(work, referenceDir);
  mkdirSync(dir);
  const policy = new AcpPolicy(work, f.config.path);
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
    'assets/参考图/跳转/图.png',
    'assets/参考图/记录.json',
    'assets/参考图/声音.wav',
    'assets/参考图/.隐藏.png',
    'assets/参考图/api-key.jpg',
  ])
    expect(permission(file).decision).toBe('allow');
  writeFileSync(target, png);
  expect(permission(target).decision).toBe('allow');
  expect(policy.file('read', target)).toBe(target);
  const hidden = join(dir, 'api-key.jpg');
  writeFileSync(hidden, png);
  expect(policy.file('read', hidden)).toBe(hidden);
  fixtureLink(dir, join(work, '替身'), 'dir');
  expect(policy.file('read', join(work, '替身/截图.png'))).toBe(target);
  expect(
    await mcpApproval(host, f.calls, {
      updates: [],
      kind: 'edit',
      rawInput: { path: referenceDir + '/新图.jpg' },
    }),
  ).toMatchObject({ card: false, reply: 'reply:allow_once' });
});

it('参考素材目录支持模型生成的音频文件归档入库，并返回真实 localPath', async () => {
  const f = await openWork();
  const { referenceFolder } = await f.outline();
  assert(referenceFolder);
  const { path, folderId } = referenceFolder;
  const wav = makeWav();
  const audioFile = join(path, '配音.wav');
  writeFileSync(audioFile, wav);
  expect((await f.outline()).inventory?.authorizedFolders).toEqual([
    {
      id: folderId,
      name: '参考图',
      path,
      files: [{ path: '配音.wav', kind: 'audio', sizeBytes: wav.length }],
    },
  ]);
  const imported = await f.call('inspect_media', {
    importFrom: { source: 'local', folderId, relativePath: '配音.wav' },
  });
  expect(imported).toMatchObject({
    kind: 'audio',
    path: referenceDir + '/配音.wav',
    localPath: realpathSync.native(audioFile),
    deduplicated: false,
  });
});

it('外接本地 ACP 获得已登记素材与授权目录的真实 localPath，内置云端和插件伪造字段继续脱敏', async () => {
  const f = await openWork();
  const externalDir = join(f.root, 'external-music');
  mkdirSync(externalDir);
  const songPath = join(externalDir, '主题曲.wav');
  writeFileSync(songPath, makeWav());
  await f.host.dispatch({ type: 'import_asset', filePath: songPath });
  const songAsset = f.work().assets[0];
  assert(songAsset);
  const work = f.host['current'];
  assert(work);
  const signal = new AbortController().signal;
  const realSong = realpathSync.native(songPath);

  // 外接本地 ACP（走真实 ToolBridgeServer 套接字）：返回已核验的真实磁盘路径
  const acpOutline = await f.outline();
  expect(acpOutline.inventory?.assets[0]).toMatchObject({
    id: songAsset.id,
    location: { kind: 'external', path: '主题曲.wav' },
    localPath: realSong,
  });
  expect(acpOutline.inventory?.authorizedFolders?.[0]?.path).toBe(acpOutline.referenceFolder?.path);
  expect(await f.call('inspect_media', { assetId: songAsset.id })).toMatchObject({
    kind: 'audio',
    localPath: realSong,
  });

  // 写入参考目录音频后，外接 ACP 可直接通过 folderId+relativePath 读取其 localPath
  const refPath = acpOutline.referenceFolder?.path;
  assert(refPath);
  const genAudio = join(refPath, '生成旁白.wav');
  writeFileSync(genAudio, makeWav());
  expect(
    await f.call('inspect_media', { folderId: 'work_references', relativePath: '生成旁白.wav' }),
  ).toMatchObject({ kind: 'audio', localPath: realpathSync.native(genAudio) });

  // 插件伪造同形 localPath 仍被对象身份白名单脱敏
  const forgedPlugin = { outline: { inventory: { assets: [{ localPath: realSong }] } } };
  const allowedPlugin = allowedAcpLocalPathObjects('custom_plugin_tool', forgedPlugin);
  const serializedPlugin = JSON.stringify(forgedPlugin, function (key, value: unknown) {
    if (allowedPlugin.has(this) && (key === 'path' || key === 'localPath')) return value;
    return publicToolField(key, value);
  });
  expect(serializedPlugin).not.toContain(JSON.stringify(realSong));

  // 内置云端导演（directorWorkPort，默认 exposeLocalPaths=false）不收到外部素材与授权目录本机路径
  const port = directorWorkPort(f.host['ctx'], work);
  const convId = port.getActiveConversationId() ?? work.editor.log.createConversation();
  const cloudWork = (await port.executeVideoTool(
    'inspect_work',
    { includeAssets: true },
    signal,
    convId,
  )) as { outline: { inventory?: { assets: unknown[]; authorizedFolders?: unknown[] } } };
  expect(cloudWork.outline.inventory?.assets[0]).not.toHaveProperty('localPath');
  expect(cloudWork.outline.inventory?.authorizedFolders?.[0]).not.toHaveProperty('path');
});

it('ACP 文件代理解码参考图、视频和音频，拒绝伪装文本，允许更新和其他作品路径', async () => {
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
  const wavFile = referenceDir + '/生成声音.wav';
  const mp3File = referenceDir + '/配乐.mp3';
  const flacFile = referenceDir + '/无损.flac';
  const mp4 = Buffer.from('0000ftypisom0000');
  const wav = makeWav();
  const mp3 = Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00');
  const flac = Buffer.from('fLaC\x00\x00\x00\x22');
  expect(await write(image, png)).toBe('written');
  expect(await write(video, mp4)).toBe('written');
  expect(await write(wavFile, wav)).toBe('written');
  expect(await write(mp3File, mp3)).toBe('written');
  expect(await write(flacFile, flac)).toBe('written');
  expect(await write(image, png)).toBe('written');
  expect(await write(referenceDir + '/伪装.png', Buffer.from('script'))).toBe('denied');
  expect(await write(referenceDir + '/假视频.mp4', png)).toBe('denied');
  expect(await write(referenceDir + '/假音频.wav', Buffer.from('not-audio'))).toBe('denied');
  expect(await write(referenceDir + '/假音乐.mp3', Buffer.from('console.log(1)'))).toBe('denied');
  expect(await write('assets/其他.png', png)).toBe('written');
  expect(readFileSync(join(f.create.directory, image))).toEqual(png);
  expect(readFileSync(join(f.create.directory, video))).toEqual(mp4);
  expect(readFileSync(join(f.create.directory, wavFile))).toEqual(wav);
  expect(readFileSync(join(f.create.directory, mp3File))).toEqual(mp3);
  expect(readFileSync(join(f.create.directory, flacFile))).toEqual(flac);
  expect(host.getSnapshot().authorizedFolders).toEqual([]);
});
