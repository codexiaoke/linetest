import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { fixtureLink } from '../../__tests__/fixture-link.js';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import {
  addAuthorizedFolder,
  listAuthorizedFolders,
  removeAuthorizedFolder,
  resolveAuthorizedFile,
  scanAuthorizedFolder,
} from '../cards/authorized-folders.js';
import { authorizeUserMessagePaths, messagePathCandidates } from '../cards/user-message-paths.js';

function fixture() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-mentions-')));
  const work = join(root, 'work');
  const home = join(root, 'creator');
  mkdirSync(work);
  mkdirSync(home);
  vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', home);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, home, work, authorize: (text: string) => authorizeUserMessagePaths(work, text) };
}

it('从中英文消息独立提取带引号、反引号、盘符、中文和空格的路径，不截取网址或相对路径', () => {
  const text =
    '用“/Users/小可/第一 幕.png”，参考 `~/台词 稿.md`、' +
    String.raw`"C:\Users\小可\My Footage\开场.mov" 和 D:/镜头/采访.wav` +
    '；再用/home/user/补拍。不要用 https://example.com/x /tmp/素材 2/片头.png';
  expect(Array.from(messagePathCandidates(text), (item) => item.raw)).toEqual([
    '/Users/小可/第一 幕.png',
    '~/台词 稿.md',
    String.raw`C:\Users\小可\My Footage\开场.mov`,
    'D:/镜头/采访.wav',
    '/home/user/补拍',
    '/tmp/素材 2/片头.png',
  ]);
  expect([
    ...messagePathCandidates('https://a.com/foo file:///tmp/bar ../tmp/a.md foo/tmp/b.txt'),
  ]).toEqual([]);
});

it('展开用户主目录，按完整路径核验含空格原件，重复提及只登记一次，缺失原件不能放开短目录', () => {
  const { home, work, authorize } = fixture();
  mkdirSync(join(home, '图片'));
  mkdirSync(join(home, '图片 合集'));
  const media = join(home, '图片 合集', '封 面.png');
  writeFileSync(media, 'png');
  const cover = join(home, '图片', '（封面）.png');
  writeFileSync(cover, '封面');
  const result = authorize(
    '用 ~/图片 合集/封 面.png 做封面，另有 "~/图片 合集/封 面.png" 和 ~/图片 缺失/海报.png，~/图片/（封面）.png',
  );
  expect([...result.mediaPaths]).toEqual([media, cover]);
  expect(result.changed).toBe(false);
  expect(listAuthorizedFolders(work)).toEqual([]);
  const dirOnly = authorize('用 ~/图片 里的视频帮我剪一条竖屏');
  expect(dirOnly.changed).toBe(true);
  expect(listAuthorizedFolders(work).map((item) => item.path)).toEqual([join(home, '图片')]);
});

it('单文稿独立持久化，兼容旧清单，目录和文稿可分别去重与移除', () => {
  const { home, work, root, authorize } = fixture();
  const file = join(home, '分镜 稿.md');
  const folder = join(root, '本地 参考');
  mkdirSync(folder);
  writeFileSync(file, '开场');
  writeFileSync(join(home, '私稿.md'), '不应暴露');
  mkdirSync(join(work, '.linetest'));
  const stored = join(work, '.linetest/authorized-folders.json');
  writeFileSync(stored, JSON.stringify({ folders: [{ id: 'old', name: '旧授权', path: folder }] }));
  const text = "请参考 '" + file + "'，素材在 “" + folder + '”';
  expect(authorize(text).changed).toBe(true);
  expect(authorize(text).changed).toBe(false);
  const [old, doc] = listAuthorizedFolders(work);
  expect(old?.id).toBe('old');
  if (!doc) throw new Error('缺少文稿授权');
  expect(doc.path).toBe(file);
  expect(scanAuthorizedFolder(doc)).toMatchObject({
    files: [{ kind: 'document', path: basename(file) }],
    docCount: 1,
    mediaCount: 0,
  });
  expect(resolveAuthorizedFile(work, doc.id, basename(file)).absolutePath).toBe(file);
  for (const path of ['私稿.md', '../私稿.md', file, './分镜 稿.md', '子目录/分镜 稿.md']) {
    expect(() => resolveAuthorizedFile(work, doc.id, path)).toThrow();
  }
  expect(removeAuthorizedFolder(work, 'old')).toBe(true);
  expect(listAuthorizedFolders(work)).toEqual([doc]);
  expect(removeAuthorizedFolder(work, doc.id)).toBe(true);
  expect(listAuthorizedFolders(work)).toEqual([]);
  expect(readFileSync(file, 'utf8')).toBe('开场');
});

it('拒绝根、主目录、隐藏项、凭据、穿越、软硬链接与不支持的媒体，忽略不存在路径', () => {
  const { root, home, work, authorize } = fixture();
  const names = [
    '.linetest/config.json',
    '.ssh/id_rsa',
    '.aws/profile.json',
    '.gnupg/a.md',
    '.kube/config.yaml',
    '.npmrc',
    '.netrc',
    '.env',
    '.env.json',
    '.hidden/稿.md',
    '.hidden.png',
    'MySeCreTs.json',
    'credentials.txt',
    'id_rsa.txt',
    'private-key.json',
    'access_token.json',
    'logo.glb',
    'run.sh',
  ];
  for (const name of names) {
    mkdirSync(join(home, name, '..'), { recursive: true });
    writeFileSync(join(home, name), '仅合成夹具');
  }
  const outside = join(root, '未点名');
  mkdirSync(outside);
  const privateDoc = join(outside, '稿.md');
  writeFileSync(privateDoc, '不得读取');
  fixtureLink(privateDoc, join(home, '软链.md'));
  fixtureLink(outside, join(home, '入口'), 'dir');
  linkSync(join(home, '.linetest/config.json'), join(home, '普通.json'));
  const bad = [
    ...names.map((name) => '~/' + name),
    '/',
    '~',
    '~/',
    home,
    root,
    '~/入口',
    '~/入口/稿.md',
    '~/软链.md',
    '~/普通.json',
    '~/../未点名/稿.md',
    home + '/../未点名',
    '../' + outside,
    '~/不存在.png',
    '/etc',
    '/private/etc',
    '/System',
    '/Library',
    '/proc',
    '/sys',
    'C:\\',
    'D:/',
    'C:\\Windows',
    'C:\\ProgramData',
    '//server/share',
    'https://example.test' + outside,
  ];
  const result = authorize(bad.join('\n'));
  expect(result.changed).toBe(false);
  expect([...result.mediaPaths]).toEqual([]);
  expect(listAuthorizedFolders(work)).toEqual([]);
});

it('目录扫描和按名读取同步排除敏感子项，授权完成后换成链接也不能借用旧授权', () => {
  const { home, work, root, authorize } = fixture();
  const folder = join(home, '项目');
  const file = join(home, '参考.md');
  mkdirSync(folder);
  writeFileSync(file, '参考稿');
  mkdirSync(join(folder, '.ssh'));
  writeFileSync(join(folder, '.ssh/key.txt'), '私密');
  writeFileSync(join(folder, 'credential.json'), '私密');
  writeFileSync(join(folder, '公开.txt'), '公开');
  fixtureLink(file, join(folder, '稿.md'));
  authorize(folder + '\n' + file);
  const [dir, doc] = listAuthorizedFolders(work);
  if (!dir || !doc) throw new Error('未完成测试准备');
  expect(scanAuthorizedFolder(dir).files.map((entry) => entry.path)).toEqual(['公开.txt']);
  for (const name of ['.ssh/key.txt', 'credential.json', '稿.md', '../参考.md']) {
    expect(() => resolveAuthorizedFile(work, dir.id, name)).toThrow();
  }
  expect(() => resolveAuthorizedFile(work, dir.id, '缺失.md')).toThrow(
    '找不到文件或文件路径超出已授权目录边界：缺失.md',
  );
  renameSync(folder, join(root, '移走'));
  rmSync(file);
  fixtureLink(join(root, '移走'), folder, 'dir');
  fixtureLink(join(root, '移走/公开.txt'), file);
  expect(listAuthorizedFolders(work)).toEqual([]);
  expect(scanAuthorizedFolder(dir).files).toEqual([]);
  expect(scanAuthorizedFolder(doc).files).toEqual([]);
  expect(() => resolveAuthorizedFile(work, doc.id, '参考.md')).toThrow();
});

it('扫描到第六层，超过 200 个文件不截断，超过 1000 个才提示截断', () => {
  const { home, work } = fixture();
  const folder = join(home, '素材');
  const level6 = join(folder, '1/2/3/4/5/6');
  mkdirSync(join(level6, '7'), { recursive: true });
  writeFileSync(join(level6, '底图.png'), 'png');
  writeFileSync(join(level6, '7/更深.png'), 'png');
  const record = addAuthorizedFolder(work, folder);
  for (let i = 0; i < 999; i++) writeFileSync(join(folder, i + '.md'), '');
  expect(scanAuthorizedFolder(record)).toMatchObject({
    truncated: false,
    mediaCount: 1,
    docCount: 999,
  });
  writeFileSync(join(folder, '其他.md'), '');
  const limited = scanAuthorizedFolder(record);
  expect(limited.files).toHaveLength(1000);
  expect(limited.truncated).toBe(true);
});

it('裸路径紧跟中文或英文括号说明，或包裹在括号内时，仍能正确提取真实文件并保留含括号文件名', () => {
  const { home, work } = fixture();
  const clip = join(home, '棚拍口播_1080p.mp4');
  const parenName = join(home, '口播（终版）.mp4');
  const doc = join(home, '脚本.md');
  writeFileSync(clip, 'mp4');
  writeFileSync(parenName, 'mp4');
  writeFileSync(doc, '# 标题');
  const res = authorizeUserMessagePaths(
    work,
    `请用 ${clip}（15 秒无声 1080p 棚拍视频）和（${parenName}），文稿在(${doc})`,
  );
  expect([...res.mediaPaths]).toEqual([clip, parenName]);
  expect(listAuthorizedFolders(work).map((item) => item.name)).toEqual(['脚本.md']);
});
