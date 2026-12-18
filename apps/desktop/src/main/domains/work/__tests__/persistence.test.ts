import {
  mkdtempSync,
  mkdirSync,
  statSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  rmSync,
  renameSync,
  realpathSync,
  existsSync,
} from 'node:fs';
import { fixtureLink } from '../../__tests__/fixture-link.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { ClipSchema, EditProposalSchema, type WorkDocument } from '@linetest/contracts';
import { AppConfigStore } from '../../../infra/config/config-store.js';
import { writeFileAtomic } from '../../../infra/atomic-fs.js';
import { AcpPolicy } from '../../../infra/acp-policy.js';
import { WorkRepository } from '../storage/work-repository.js';
import { WorkEditor } from '../editor/work-editor.js';
import { SessionLog } from '../storage/session-log.js';
import { basicDomain } from '../../../infra/ports.js';

let root: string;
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-store-')));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
describe('磁盘边界', () => {
  it('LINETEST_CONFIG_DIR 仅重定位应用偏好，显式目录优先', () => {
    vi.stubEnv('LINETEST_CONFIG_DIR', '  ' + join(root, 'isolated') + ' ');
    try {
      const store = new AppConfigStore();
      expect(store.path).toBe(join(root, 'isolated/config.json'));
      store.write({ ...store.read(), preferredAgent: { id: 'pi', command: 'pi-acp', args: [] } });
      expect(new AppConfigStore().read().preferredAgent?.id).toBe('pi');
      expect(new AppConfigStore(root).read().preferredAgent).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('成功和失败的原子替换都清理同目录临时文件', () => {
    const path = join(root, 'test');
    writeFileAtomic(path, '旧');
    writeFileAtomic(path, '新');
    expect(readFileSync(path, 'utf8')).toBe('新');
    mkdirSync(join(root, 'folder'));
    expect(() => writeFileAtomic(join(root, 'folder'), '无效')).toThrow();
    expect(readdirSync(root).sort()).toEqual(['folder', 'test']);
  });
  it('配置缺失采用暗色，持久化 0600，损坏的 JSON 与 Schema 均报错', () => {
    const store = new AppConfigStore(root),
      cfg = store.read();
    expect(cfg.uiTheme).toBe('dark');
    store.write({ ...cfg, uiTheme: 'system' });
    expect(store.resolveTheme(store.read().uiTheme, () => 'light')).toBe('light');
    if (process.platform !== 'win32') expect(statSync(store.path).mode & 0o777).toBe(0o600);
    writeFileSync(store.path, '{');
    expect(() => store.read()).toThrow();
    writeFileSync(store.path, '{"uiTheme":"invalid"}');
    expect(() => store.read()).toThrow();
  });
  it('校验真实路径、已授权读目录、隐藏配置、缺失路径、悬空链接和借道暂存目录的写入', () => {
    const work = join(root, 'work'),
      src = join(root, 'src');
    mkdirSync(join(work, 'scenes/.staging'), { recursive: true });
    mkdirSync(src);
    const config = join(src, 'config.json');
    writeFileSync(config, '{}');
    writeFileSync(join(src, 'source.ts'), '');
    writeFileSync(join(work, 'linetest.json'), '{}');
    const policy = new AcpPolicy(work, [src], config);
    expect(policy.decide('read', join(src, 'source.ts'))).toBe('allow');
    expect(policy.decide('read', config)).toBe('deny');
    expect(policy.decide('write', join(src, 'source.ts'))).toBe('deny');
    expect(policy.decide('write', 'scenes/.staging/demo.tsx')).toBe('allow');
    for (const path of [
      'linetest.json',
      'scenes/.staging/../bad.ts',
      'scenes/ok.ts',
      'scenes/.staging/foo.js',
      '~/test',
      'a\0b',
      'scenes/.staging/nested/file.ts',
    ])
      expect(policy.decide('write', path)).toBe('deny');
    expect(policy.decide('read', 'missing')).toBe('deny');
    expect(policy.decide('write')).toBe('deny');
    expect(policy.decide('execute')).toBe('ask');
    for (const path of ['.pi', '.pi/mcp.json', '.linetest/index.sqlite', 'linetest.json']) {
      expect(() => policy.file('write', path)).toThrow();
      expect(
        policy.permission({ toolCallId: 'pi-config', kind: 'edit', locations: [{ path }] })
          .decision,
      ).toBe('deny');
      expect(policy.decide('sensitive', path)).toBe('deny');
    }
    fixtureLink(join(src, 'source.ts'), join(work, 'scenes/.staging/alias.ts'));
    fixtureLink(join(root, 'missing'), join(work, 'scenes/.staging/dangling.ts'));
    expect(policy.decide('write', 'scenes/.staging/alias.ts')).toBe('deny');
    expect(policy.decide('write', 'scenes/.staging/dangling.ts')).toBe('deny');
    renameSync(join(work, 'scenes/.staging'), join(work, 'scenes/old'));
    fixtureLink(src, join(work, 'scenes/.staging'), 'dir');
    expect(policy.decide('write', 'scenes/.staging/new.ts')).toBe('deny');
  });
  it('Codex 命令逐次确认，明示清单、私有目录和作品外路径时硬拒绝，结构化编辑仍按路径审批', () => {
    const cwd = join(root, 'work files');
    mkdirSync(cwd);
    const policy = new AcpPolicy(cwd, [], join(root, 'config.json'));
    const call = { toolCallId: 'cmd', kind: 'execute' as const };
    const decision = (command: string, args?: string[]) =>
      policy.permission({ ...call, rawInput: { command, args, cwd } }, true).decision;
    for (const command of [
      'echo x>./linetest.json',
      'cat ".linetest/index.sqlite"',
      'cat ~/.linetest/config.json',
      'ls ~/Documents',
      'touch ../a.txt',
      'touch "' + join(root, 'outside.txt') + '"',
      'touch --reference=' + join(root, 'outside.txt'),
    ])
      expect(decision(command)).toBe('deny');
    expect(decision('touch', ['linetest.json'])).toBe('deny');
    expect(decision('touch "' + join(cwd, 'a.txt') + '"')).toBe('confirm');
    expect(decision('touch linetest.json.bak')).toBe('confirm');
    expect(policy.permission({ ...call, title: 'MCP tool call approval' }, true).decision).toBe(
      'ask',
    );
    const edit = { toolCallId: 'edit', kind: 'edit' as const };
    expect(
      policy.permission({ ...edit, locations: [{ path: 'linetest.json' }] }, true).decision,
    ).toBe('deny');
    expect(
      policy.permission({ ...edit, locations: [{ path: 'scenes/.staging/test.tsx' }] }, true),
    ).toEqual({ decision: 'allow', staging: [join(cwd, 'scenes/.staging/test.tsx')] });
  });
  it('旧对话只剩通道名时不续接，含 NUL 和中文参数的完整旧键按原值读回', () => {
    const repo = WorkRepository.create(join(root, 'work'), basicDomain.create('旧对话', '16:9'));
    try {
      const log = new SessionLog(repo.index, () => {});
      log.createConversation();
      log.saveSession('old', 'codex');
      expect(log.savedSession()).toBeUndefined();
      const agentKey = 'codex\0codex-acp\0--profile\0配置一';
      log.saveSession('saved', agentKey);
      expect(log.savedSession()).toEqual({ sessionId: 'saved', agentKey });
    } finally {
      repo.close();
    }
  });
  it('仓库校验正式清单，转正时防重名覆盖、多文件回滚，删除索引后自动重建出处和素材引用', () => {
    const directory = join(root, 'work');
    const work: WorkDocument = basicDomain.create('合成作品', '16:9');
    const track = work.tracks[0];
    if (!track) throw new Error('缺主轨');
    work.assets.push({
      id: 'img',
      sha256: 'a'.repeat(64),
      kind: 'image',
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/image.png' },
    });
    track.clips.push(
      ClipSchema.parse({
        id: 'clip',
        title: '合成片段',
        range: { startTick: 0, endTick: 60000 },
        takes: [{ id: 'a', label: '初始', payload: { kind: 'media', assetId: 'img' } }],
        activeTakeId: 'a',
        provenance: [
          {
            id: 'src',
            source: { kind: 'code', file: 'demo/main.ts', startLine: 1, endLine: 2 },
            licenseStatus: 'unconfirmed',
          },
        ],
      }),
    );
    const repo = WorkRepository.create(directory, work);
    const stage = 'scenes/.staging/a.tsx',
      other = 'scenes/.staging/b.ts';
    try {
      const snap = repo.saveSnapshot('第一版');
      repo.work.metadata.title = '新版本';
      repo.save(repo.work);
      expect(
        JSON.parse(readFileSync(join(directory, 'linetest.json'), 'utf8')).metadata.title,
      ).toBe('新版本');
      expect(repo.listSnapshots()).toEqual([snap]);
      repo.save(repo.readSnapshot(snap.id));
      expect(repo.work.metadata.title).toBe('合成作品');
      expect(() => repo.readSnapshot('../outside')).toThrow();
      const dirty = structuredClone(work);
      dirty.tracks[0]?.clips[0]?.takes.push({
        id: 'b',
        label: '备选',
        payload: { kind: 'custom_scene', path: stage, props: {} },
      });
      expect(() => repo.save(dirty)).toThrow();
      expect(readFileSync(join(directory, 'linetest.json'), 'utf8')).not.toContain('.staging');
      writeFileAtomic(join(directory, stage), '候选');
      writeFileAtomic(join(directory, other), '另一个');
      writeFileAtomic(join(directory, 'scenes/b.ts'), '正式');
      const editor = new WorkEditor(
        repo,
        new SessionLog(repo.index, () => {}),
        basicDomain,
        () => {},
      );
      const names = [stage, other];
      const card = editor.propose(
        EditProposalSchema.parse({
          summary: '两个候选',
          stagingScenePaths: names,
          commands: names.map((path) => ({
            type: 'add_take',
            clipId: 'clip',
            take: { id: path, label: path, payload: { kind: 'custom_scene', path, props: {} } },
          })),
        }),
      );
      expect(() => editor.review(card.cardId, 'accept')).toThrow();
      expect(existsSync(join(directory, stage))).toBe(true);
      expect(existsSync(join(directory, 'scenes/a.tsx'))).toBe(false);
      expect(readFileSync(join(directory, 'scenes/b.ts'), 'utf8')).toBe('正式');
      rmSync(join(directory, 'scenes/b.ts'));
      editor.review(card.cardId, 'accept');
      expect(readFileSync(join(directory, 'scenes/a.tsx'), 'utf8')).toBe('候选');
      expect(existsSync(join(directory, other))).toBe(false);
      editor.history('undo');
    } finally {
      repo.close();
    }
    rmSync(join(directory, '.linetest/index.sqlite'));
    const reopened = WorkRepository.open(directory);
    try {
      expect(
        reopened.index.queryProvenance({ source: 'main.ts' }).matches.map((m) => m.clipId),
      ).toEqual(['clip']);
      expect(
        reopened.index.queryProvenance({ clipId: 'clip', source: 'demo/main.ts' }).matches,
      ).toHaveLength(1);
      expect(reopened.index.assetReferences('img')).toEqual(['clip']);
      expect(reopened.work).toEqual(work);
    } finally {
      reopened.close();
    }
  });
});
