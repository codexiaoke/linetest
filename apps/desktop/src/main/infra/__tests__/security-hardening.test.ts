import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  closeSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EditProposalSchema } from '@linetest/contracts';
import { transpileCustomSceneSource } from '../media/custom-scene-compiler.js';
import { terminateAgent } from '../../agent/acp/agent-process.js';
import { coreDomain } from '../ports.js';
import { SessionLog } from '../../domains/work/storage/session-log.js';
import { WorkEditor } from '../../domains/work/editor/work-editor.js';
import { WorkRepository } from '../../domains/work/storage/work-repository.js';

let root: string;
let repo: WorkRepository;
const name = 'scenes/.staging/demo.ts';
const published = 'scenes/demo.ts';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lt-hardening-'));
  repo = WorkRepository.create(root, coreDomain.create('合成作品', '16:9'));
});
afterEach(() => {
  vi.restoreAllMocks();
  repo.close();
  rmSync(root, { recursive: true, force: true });
});
function editor() {
  return new WorkEditor(repo, new SessionLog(repo.index, () => {}), coreDomain, () => {});
}
function reopen() {
  repo.close();
  repo = WorkRepository.open(root);
  return editor();
}
function proposal(zeroChange = false) {
  return EditProposalSchema.parse({
    summary: '新候选',
    stagingScenePaths: [name],
    commands: [
      {
        type: 'add_clip',
        trackId: 'main',
        clip: {
          id: 'intro',
          title: '开场',
          range: { startTick: 0, endTick: 60000 },
          activeTakeId: 'take',
          takes: [
            { id: 'take', label: '初始', payload: { kind: 'custom_scene', path: name, props: {} } },
          ],
        },
      },
      ...(zeroChange ? [{ type: 'remove_clip', clipId: 'intro' }] : []),
    ],
  });
}
it('第二个打开者被拦截，关闭可重开，已退出进程的锁可接管', () => {
  const lock = join(root, '.linetest/work.lock');
  const original = readFileSync(lock, 'utf8');
  expect(() => WorkRepository.open(root)).toThrow('打开');
  expect(readFileSync(lock, 'utf8')).toBe(original);
  repo.close();
  expect(existsSync(lock)).toBe(false);
  const dead = spawnSync(process.execPath, ['-e', ''], { timeout: 5000 });
  expect(dead.status).toBe(0);
  writeFileSync(lock, JSON.stringify({ pid: dead.pid, instanceId: '已退出实例' }));
  repo = WorkRepository.open(root);
  expect(JSON.parse(readFileSync(lock, 'utf8'))).toMatchObject({ pid: process.pid });
  const foreign = JSON.stringify({ pid: process.pid, instanceId: '其他打开者' });
  writeFileSync(lock, foreign);
  repo.close();
  expect(readFileSync(lock, 'utf8')).toBe(foreign);
});

it('创建在清单落盘前失败会释放写锁，修复目录后可重试', () => {
  const fresh = join(root, 'fresh');
  mkdirSync(fresh);
  const conflict = join(fresh, 'scenes');
  writeFileSync(conflict, '占用目录名');
  expect(() => WorkRepository.create(fresh, repo.work)).toThrow();
  expect(existsSync(join(fresh, '.linetest/work.lock'))).toBe(false);
  rmSync(conflict);
  const retried = WorkRepository.create(fresh, repo.work);
  retried.close();
});

it('打开时保留清单原始字节的指纹，后来只改空白也会阻止覆盖', () => {
  const manifest = join(root, 'linetest.json');
  repo.close();
  const compact = JSON.stringify(repo.work);
  writeFileSync(manifest, compact);
  repo = WorkRepository.open(root);
  repo.save(repo.work);
  const external = readFileSync(manifest, 'utf8') + '\n';
  writeFileSync(manifest, external);
  expect(() => editor().command({ type: 'set_aspect_ratio', aspectRatio: '9:16' })).toThrow(
    '外部修改',
  );
  expect(readFileSync(manifest, 'utf8')).toBe(external);
  expect(repo.work.aspectRatio).toBe('16:9');
});

it.each(['原地改写', '同名同内容替换'])(
  '制卡后%s，重开仍拦截接受，拒绝仅清理本卡原件与副本',
  (change) => {
    const path = join(root, name);
    writeFileSync(path, '原始候选');
    const card = editor().propose(proposal());
    if (change === '原地改写') writeFileSync(path, '改写后的候选');
    else {
      const replacement = join(root, 'replacement');
      writeFileSync(replacement, '原始候选');
      renameSync(replacement, path);
    }
    const active = reopen();
    expect(() => active.review(card.cardId, 'preview')).toThrow('制卡后已变化');
    expect(() => active.review(card.cardId, 'accept')).toThrow('制卡后已变化');
    expect(active.log.card(card.cardId).card.status).toBe('pending');
    expect(existsSync(join(root, published))).toBe(false);
    active.review(card.cardId, 'reject');
    expect(existsSync(path)).toBe(change === '同名同内容替换');
    expect(readdirSync(join(root, '.linetest/staged-snapshots'))).toEqual([]);
  },
);

it('审阅日志写入后原件再被改写，清单提交前会撤销正式链接', () => {
  const path = join(root, name);
  writeFileSync(path, '原候选');
  const active = editor();
  const card = active.propose(proposal());
  const begin = repo.index.beginReview.bind(repo.index);
  vi.spyOn(repo.index, 'beginReview').mockImplementationOnce((intent) => {
    begin(intent);
    writeFileSync(path, '审阅期间被改写');
  });
  expect(() => active.review(card.cardId, 'accept')).toThrow('制卡后已变化');
  expect(existsSync(join(root, published))).toBe(false);
  expect(active.log.card(card.cardId).card.status).toBe('pending');
  expect(repo.index.reviewIntent()).toBeUndefined();
  expect(readFileSync(path, 'utf8')).toBe('审阅期间被改写');
});

it('按已存指纹补建丢失的副本，接受后原件的旧写句柄不能改变正式字节', () => {
  const path = join(root, name);
  const bytes = Buffer.from([0, 255, 1, 2]);
  writeFileSync(path, bytes);
  const card = editor().propose(proposal());
  const cache = join(root, '.linetest/staged-snapshots');
  const files = readdirSync(cache);
  expect(files).toHaveLength(1);
  const copy = join(cache, String(files[0]));
  expect(readFileSync(copy)).toEqual(bytes);
  rmSync(copy);
  const active = reopen();
  active.review(card.cardId, 'preview');
  expect(readFileSync(copy)).toEqual(bytes);
  const writable = openSync(path, 'r+');
  try {
    active.review(card.cardId, 'accept');
    writeSync(writable, Buffer.from([9]), 0, 1, 0);
    expect(readFileSync(join(root, published))).toEqual(bytes);
    expect(readdirSync(cache)).toEqual([]);
    expect(existsSync(path)).toBe(false);
  } finally {
    closeSync(writable);
  }
});

it('旧版待审卡在首次试看补录指纹，重开后仍使用这次基准', () => {
  writeFileSync(join(root, name), '旧候选');
  const card = coreDomain.propose(repo.work, proposal());
  editor().log.add('agent', { kind: 'modification', card });
  reopen().review(card.cardId, 'preview');
  writeFileSync(join(root, name), '新内容');
  expect(() => reopen().review(card.cardId, 'accept')).toThrow('制卡后已变化');
});

it.each(['链接前', '清单提交后'])('零净变化在%s中断，重开按实际提交点结算', (phase) => {
  writeFileSync(join(root, name), '零净变化候选');
  const active = editor();
  const card = active.propose(proposal(true));
  const manifest = readFileSync(join(root, 'linetest.json'));
  if (phase === '链接前') {
    const begin = repo.index.beginReview.bind(repo.index);
    vi.spyOn(repo.index, 'beginReview').mockImplementationOnce((intent) => {
      begin(intent);
      throw new Error('模拟中断');
    });
  } else {
    vi.spyOn(repo.index, 'reviewIntent').mockImplementationOnce(() => {
      throw new Error('模拟中断');
    });
  }
  expect(() => active.review(card.cardId, 'accept')).toThrow();
  expect(repo.index.reviewIntent()).toBeDefined();
  expect(readFileSync(join(root, 'linetest.json'))).toEqual(manifest);
  const recovered = reopen();
  const committed = phase === '清单提交后';
  expect(recovered.log.card(card.cardId).card.status).toBe(committed ? 'accepted' : 'pending');
  expect(existsSync(join(root, published))).toBe(committed);
  expect(existsSync(join(root, name))).toBe(!committed);
  expect(repo.index.reviewIntent()).toBeUndefined();
  if (!committed) recovered.review(card.cardId, 'accept');
  expect(readFileSync(join(root, published), 'utf8')).toBe('零净变化候选');
});

it.skipIf(process.platform === 'win32')(
  '组长已退出时容忍进程组 EPERM；存活时仍报告权限错误',
  async () => {
    const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], {
      detached: true,
      stdio: 'pipe',
    });
    await once(child, 'spawn');
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('合成 EPERM'), { code: 'EPERM' });
    });
    try {
      await expect(terminateAgent(child)).rejects.toThrow('EPERM');
    } finally {
      const exit = once(child, 'exit');
      child.stdin.end();
      await exit;
    }
    await expect(terminateAgent(child)).resolves.toBeUndefined();
    expect(kill).toHaveBeenLastCalledWith(-Number(child.pid), 'SIGKILL');
  },
);

it.skipIf(process.platform === 'win32')(
  '进程组先返回 EPERM 且组长随后发出退出事件时，可以完成切换清理',
  async () => {
    const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], {
      detached: true,
      stdio: 'pipe',
    });
    await once(child, 'spawn');
    const kill = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      if (signal === 'SIGTERM') child.stdin.end();
      throw Object.assign(new Error('合成 EPERM'), { code: 'EPERM' });
    });
    await expect(terminateAgent(child)).resolves.toBeUndefined();
    expect(child.exitCode).toBe(0);
    expect(kill).toHaveBeenLastCalledWith(-Number(child.pid), 'SIGKILL');
  },
);

it.skipIf(process.platform === 'win32')(
  'SIGTERM 后真实组长退出，后续 SIGKILL 返回 EPERM 仍正常结束',
  async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      detached: true,
      stdio: 'ignore',
    });
    await once(child, 'spawn');
    const kill = process.kill.bind(process);
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (signal === 'SIGKILL') {
        expect(child.signalCode).toBe('SIGTERM');
        throw Object.assign(new Error('合成终态 EPERM'), { code: 'EPERM' });
      }
      return kill(pid, signal);
    });
    await expect(terminateAgent(child)).resolves.toBeUndefined();
  },
);

it('主进程自定义画面编译在隔离 VM 领域执行，阻断动态拼接 Function 构造器逃逸与死循环', () => {
  const probe = `
    const k = 'constr' + 'uctor';
    const F = (() => 0)[k];
    if (typeof F !== 'undefined') {
      throw new Error('LEAKED_FUNCTION_CONSTRUCTOR');
    }
    export function renderFrame() {
      return '<svg></svg>';
    }
  `;
  expect(() => transpileCustomSceneSource(probe, 'scenes/probe.ts', 'svg')).not.toThrow();
  expect(() =>
    transpileCustomSceneSource(
      'while (true) {} export function renderFrame() { return "<svg></svg>"; }',
      'scenes/loop.ts',
      'svg',
    ),
  ).toThrow(/timed out/i);
});
