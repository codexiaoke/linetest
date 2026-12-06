import {
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
  readFileSync,
  linkSync,
  existsSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, vi } from 'vitest';
import { ClipSchema, EditProposalSchema, type ChatMessage } from '@linetest/contracts';
import { AppConfigStore } from '../config-store.js';
import { WorkbenchHostController } from '../workbench-controller.js';
import { WorkRepository } from '../work-repository.js';
import { basicDomain } from '../ports.js';
import { SessionLog } from '../session-log.js';
import { WorkEditor } from '../work-editor.js';
import { withMediaWork, voiceClip, tone, currentWork } from './media-fixtures.js';
import { stagedIdentity } from '../scene-files.js';

it('主进程请求可切换系统外观、撤销重做、重开快照并保存实际导出任务结果', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-ipc-'))),
    directory = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg')),
    chooseDirectory = vi.fn(async () => directory);
  const host = new WorkbenchHostController({
    config,
    chooseDirectory,
    systemTheme: () => 'light',
    exportWork: async (work, preset, path, signal, progress) => {
      signal.throwIfAborted();
      progress(0.5);
      if (!path) throw Error('测试缺少输出路径');
      writeFileSync(path, JSON.stringify([work.aspectRatio, preset.format]));
      return path;
    },
  });
  try {
    await host.dispatch({ type: 'create_work', title: '测试', directory });
    await host.dispatch({ type: 'set_ui_theme', uiTheme: 'system' });
    expect(host.getSnapshot().uiTheme).toBe('light');
    expect(config.read().uiTheme).toBe('system');
    await host.dispatch({ type: 'create_snapshot', label: '横版' });
    const snapshot = host.getSnapshot().snapshots[0];
    if (!snapshot) throw Error('缺少快照');
    await host.dispatch({
      type: 'command',
      command: { type: 'set_aspect_ratio', aspectRatio: '9:16' },
    });
    await host.dispatch({ type: 'undo' });
    expect(host.getSnapshot().redoCount).toBe(1);
    await host.dispatch({ type: 'redo' });
    const outputPath = join(root, 'synthetic.json');
    await host.dispatch({ type: 'start_export', outputPath });
    await vi.waitFor(() => expect(host.getSnapshot().jobs[0]?.state.status).toBe('completed'));
    expect(readFileSync(outputPath, 'utf8')).toBe('["9:16","mp4"]');
    expect(host.getSnapshot().jobs[0]?.snapshotId).toBe(host.getSnapshot().snapshots[0]?.id);
    await host.dispatch({ type: 'restore_snapshot', snapshotId: snapshot.id });
    await host.dispatch({ type: 'create_work', title: '切换', directory: join(root, 'other') });
    await host.dispatch({ type: 'open_work' });
    expect(chooseDirectory).toHaveBeenCalledOnce();
    const view = host.getSnapshot().view;
    expect(view.status === 'base' && view.work.aspectRatio).toBe('16:9');
    expect(host.getSnapshot().jobs[0]?.state).toEqual({ status: 'completed', outputPath });
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('调参只改内存投影；锁被重新计算，接受前再次检查当前作品', () => {
  const root = mkdtempSync(join(tmpdir(), 'lt-lock-'));
  const work = basicDomain.create('锁与投影', '16:9');
  work.tracks[0]?.clips.push(
    ClipSchema.parse({
      id: 'a',
      title: '旁白',
      range: { startTick: 0, endTick: 60000 },
      takes: [{ id: 't', label: '旁白', payload: { kind: 'narration', text: '测试', words: [] } }],
      activeTakeId: 't',
    }),
  );
  const repo = WorkRepository.create(root, work);
  try {
    const editor = new WorkEditor(
      repo,
      new SessionLog(repo.index, () => {}),
      basicDomain,
      () => {},
    );
    const card = editor.propose(
      EditProposalSchema.parse({
        summary: '移动',
        commands: [{ type: 'move_clip', clipId: 'a', trackId: 'main', startTick: 100 }],
        tunableParams: [
          {
            kind: 'slider',
            id: 'offset',
            label: '偏移',
            commandIndex: 0,
            fieldPath: ['startTick'],
            min: 0,
            max: 1000,
            step: 10,
            value: 100,
          },
        ],
      }),
    );
    editor.review(card.cardId, 'preview');
    editor.tune(card.cardId, 'offset', 200);
    expect(editor.view().work.tracks[0]?.clips[0]?.range.startTick).toBe(200);
    expect(repo.work.tracks[0]?.clips[0]?.range.startTick).toBe(0);
    editor.command({ type: 'lock_clip', clipId: 'a' });
    expect(editor.log.card(card.cardId).card.status).toBe('blocked_by_lock');
    expect(() => editor.review(card.cardId, 'accept')).toThrow('定稿锁');
    editor.command({ type: 'unlock_clip', clipId: 'a' });
    editor.review(card.cardId, 'accept');
    expect(repo.work.tracks[0]?.clips[0]?.range.startTick).toBe(200);
  } finally {
    repo.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it.each([false, true])('审阅跨文件中断后根据正式清单恢复，已提交=%s', (committed) => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-recovery-')));
  const work = basicDomain.create('恢复', '16:9'),
    next = { ...work, aspectRatio: '9:16' as const };
  const name = 'scenes/.staging/demo.ts',
    staged = join(root, name),
    published = join(root, 'scenes/demo.ts');
  const repo = WorkRepository.create(root, work);
  try {
    writeFileSync(staged, 'export const frame=1');
    const message: ChatMessage = {
      id: 'm',
      role: 'system',
      items: [{ kind: 'text', text: '审阅完成' }],
    };
    repo.index.beginReview({
      digest: createHash('sha256').update(JSON.stringify(next)).digest('hex'),
      promote: [stagedIdentity(root, name)],
      discard: [],
      messages: [message],
    });
    linkSync(staged, published);
    if (committed) writeFileSync(join(root, 'linetest.json'), JSON.stringify(next));
  } finally {
    repo.close();
  }
  const recovered = WorkRepository.open(root);
  try {
    expect(existsSync(staged)).toBe(!committed);
    expect(existsSync(published)).toBe(committed);
    expect(recovered.index.messages()).toHaveLength(committed ? 1 : 0);
    expect(recovered.index.reviewIntent()).toBeUndefined();
  } finally {
    recovered.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('快照持续暴露最近作品列表，关闭作品回首页保留列表，移除条目后持久化更新', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-recent-')));
  const first = join(root, 'first');
  const second = join(root, 'second');
  const config = new AppConfigStore(join(root, 'cfg'));
  const host = new WorkbenchHostController({ config });
  try {
    expect(host.getSnapshot().recentWorks).toEqual([]);
    await host.dispatch({ type: 'create_work', title: '第一部作品', directory: first });
    await host.dispatch({ type: 'create_work', title: '第二部作品', directory: second });
    expect(host.getSnapshot().recentWorks).toMatchObject([
      { path: second, title: '第二部作品', aspectRatio: '16:9' },
      { path: first, title: '第一部作品', aspectRatio: '16:9' },
    ]);
    await host.dispatch({ type: 'close_work' });
    expect(host.getSnapshot().view.status).toBe('empty');
    expect(host.getSnapshot().recentWorks).toHaveLength(2);
    await host.dispatch({ type: 'remove_recent_work', path: first });
    expect(host.getSnapshot().recentWorks).toMatchObject([
      { path: second, title: '第二部作品', aspectRatio: '16:9' },
    ]);
    expect(config.read().recentWorks).toMatchObject([
      { path: second, title: '第二部作品', aspectRatio: '16:9' },
    ]);
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('配音等待中切换作品，完成后提交到原作品，新作品不暴露旧素材', async () => {
  let finish: ((value: Uint8Array) => void) | undefined;
  const ttsSynthesizer = vi.fn(
    () =>
      new Promise<Uint8Array>((resolve) => {
        finish = resolve;
      }),
  );
  await withMediaWork(
    async (host, directory, root) => {
      await host.dispatch({
        type: 'command',
        command: { type: 'add_clip', trackId: 'voice', clip: voiceClip('v', '测试。') },
      });
      const generation = host.dispatch({ type: 'generate_tts', clipId: 'v' });
      await vi.waitFor(() => expect(ttsSynthesizer).toHaveBeenCalledOnce());
      const switching = host.dispatch({
        type: 'create_work',
        directory: join(root, 'other'),
        title: '新作品',
      });
      finish?.(tone());
      await Promise.all([generation, switching]);
      expect(currentWork(host).assets).toEqual([]);
      await host.dispatch({ type: 'open_work', directory });
      const asset = currentWork(host).assets[0];
      if (!asset) throw Error('原作品缺少素材');
      await expect(host.readAsset(asset.id)).resolves.toMatchObject({ mimeType: 'audio/wav' });
      await host.dispatch({ type: 'close_work' });
      await expect(host.readAsset(asset.id)).rejects.toThrow('打开作品');
    },
    { ttsSynthesizer },
  );
});
