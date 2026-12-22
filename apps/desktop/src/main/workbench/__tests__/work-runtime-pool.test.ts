import { existsSync, realpathSync } from 'node:fs';
import { fixtureLink } from '../../domains/__tests__/fixture-link.js';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { withMediaWork } from '../../__tests__/fixtures/media-fixtures.js';
import { buildTrayPresentation } from '../../app/tray-manager.js';
import { WorkRepository } from '../../domains/work/index.js';
import { PowerSaveCoordinator } from '../../infra/power-save.js';
import { GlobalResourceScheduler } from '../../infra/resource-scheduler.js';
import type { HostOptions } from '../types.js';

function exporting(capacity = 2) {
  const adapter = { start: vi.fn(() => 0), stop: vi.fn() };
  const powerSave = new PowerSaveCoordinator(adapter);
  const scheduler = new GlobalResourceScheduler({ ffmpeg: capacity });
  const pending = new Map<
    string,
    { resolve: (path: string) => void; reject: (error: Error) => void }
  >();
  const exportWork = vi.fn<NonNullable<HostOptions['exportWork']>>(
    async (_work, dir, _preset, { signal, progress }) => {
      return new Promise<string>((resolve, reject) => {
        pending.set(dir, { resolve, reject });
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        progress?.(0.32);
      });
    },
  );
  const confirmInterruptWork = vi
    .fn<NonNullable<HostOptions['confirmInterruptWork']>>()
    .mockResolvedValue('stay');
  return { adapter, options: { powerSave, scheduler, exportWork, confirmInterruptWork }, pending };
}

it.each(['completed', 'failed'])(
  '前景空闲仍显示后台进度，%s 时自动归还租约并保留待查看摘要',
  async (status) => {
    const { options, adapter, pending } = exporting();
    await withMediaWork(async (host, directory) => {
      await host.dispatch({ type: 'start_export' });
      await host.dispatch({ type: 'close_work' });
      const snapshot = host.getSnapshot();
      expect(snapshot.view.status).toBe('empty');
      expect(snapshot.backgroundWorks[0]).toMatchObject({
        status: 'running',
        workDirectory: directory,
        exportProgress: 0.32,
      });
      expect(buildTrayPresentation(snapshot).menu[0]).toMatchObject({
        label: '后台制作中（1 部作品）…',
      });
      expect(options.powerSave.activeCount).toBe(1);
      expect(options.scheduler.snapshot().ffmpeg.active).toBe(1);
      const changed = vi.fn();
      host.subscribe(changed);
      options.exportWork.mock.calls[0]?.[3].progress?.(0.85);
      expect(changed.mock.lastCall?.[0].backgroundWorks[0].exportProgress).toBe(0.85);
      const task = pending.get(directory);
      if (!task) throw new Error('任务未启动');
      if (status === 'completed') task.resolve(join(directory, 'completed.mp4'));
      else task.reject(new Error('合成失败，内部信息'));
      await vi.waitFor(() => expect(host.getSnapshot().backgroundWorks[0]?.status).toBe(status));
      expect(JSON.stringify(host.getSnapshot().backgroundWorks)).not.toContain('内部信息');
      expect(adapter.stop).toHaveBeenCalledWith(0);
      expect(options.powerSave.activeCount).toBe(0);
      expect(options.scheduler.snapshot().ffmpeg.active).toBe(0);
      const resumed = await host.dispatch({ type: 'open_work', directory });
      expect(resumed).toEqual({
        opened: true,
        target: { workDirectory: directory, workId: snapshot.backgroundWorks[0]?.workId },
      });
      // 切回后台作品后再选同一目录，也应返回同一个目标。
      expect(await host.dispatch({ type: 'open_work', directory })).toEqual(resumed);
      expect(host.getSnapshot().jobs[0]?.state.status).toBe(status);
    }, options);
  },
);

it('满池先取目标再交换，第三部作品需确认，取消只释放目标写锁和防休眠租约', async () => {
  const { options, adapter } = exporting();
  const { powerSave, confirmInterruptWork, exportWork } = options;
  await withMediaWork(async (host, directory, root) => {
    const first = host['current'];
    const another = join(root, 'another');
    await host.dispatch({ type: 'start_export' });
    await host.dispatch({ type: 'create_work', directory: another, title: '第二部' });
    const second = host['current'];
    await host.dispatch({ type: 'start_export' });
    expect(powerSave.activeCount).toBe(2);
    expect(adapter.start).toHaveBeenCalledOnce();
    await host.dispatch({ type: 'open_work', directory });
    expect(host['current']).toBe(first);
    expect(host.getSnapshot().backgroundWorks[0]?.workDirectory).toBe(another);
    expect(confirmInterruptWork).not.toHaveBeenCalled();
    const third = join(root, 'third');
    await host.dispatch({ type: 'create_work', directory: third, title: '第三部' });
    expect(confirmInterruptWork).toHaveBeenCalledOnce();
    expect(existsSync(third)).toBe(false);
    await expect(
      host.dispatch({ type: 'cancel_background_work', workDirectory: directory }),
    ).rejects.toThrow('后台作品不存在');
    expect(first?.disposed).toBe(false);
    await host.dispatch({ type: 'cancel_background_work', workDirectory: another });
    expect(second?.disposed).toBe(true);
    expect(exportWork.mock.calls[1]?.[3].signal.aborted).toBe(true);
    expect(host.getSnapshot().backgroundWorks).toEqual([]);
    expect(powerSave.activeCount).toBe(1);
    expect(adapter.stop).not.toHaveBeenCalled();
    const reopened = WorkRepository.open(another);
    try {
      expect(reopened.index.jobs()[0]?.state.status).toBe('cancelled');
    } finally {
      reopened.close();
    }
    await host.close();
    expect(first?.disposed).toBe(true);
    expect(powerSave.activeCount).toBe(0);
    expect(adapter.stop).toHaveBeenCalledOnce();
  }, options);
});

it('跨作品共享编码器并发名额，排队期间退出会释放所有前后台写锁', async () => {
  const { options } = exporting(1);
  await withMediaWork(
    async (host, directory, root) => {
      const dirs = [directory, join(root, 'second'), join(root, 'third')];
      await host.dispatch({ type: 'start_export' });
      for (const path of dirs.slice(1)) {
        await host.dispatch({ type: 'create_work', directory: path, title: '新作品' });
        await host.dispatch({ type: 'start_export' });
      }
      expect(host.getSnapshot().backgroundWorks).toHaveLength(2);
      expect(options.powerSave.activeCount).toBe(3);
      expect(options.scheduler.snapshot().ffmpeg).toMatchObject({ active: 1, queuedForeground: 2 });
      await host.close();
      expect(options.scheduler.snapshot().ffmpeg).toMatchObject({ active: 0, queuedForeground: 0 });
      expect(options.powerSave.activeCount).toBe(0);
      for (const path of dirs) WorkRepository.open(path).close();
    },
    { ...options, maxBackgroundWorks: 2 },
  );
});

it('同课程切集保留后台，切换到其他课程或关闭整课需确认并收回课节', async () => {
  const { options } = exporting();
  const { confirmInterruptWork, powerSave } = options;
  await withMediaWork(async (host, _directory, root) => {
    await host.dispatch({ type: 'create_course', directory: join(root, 'course'), title: '原课' });
    for (const title of ['第一课', '第二课'])
      await host.dispatch({ type: 'create_course_episode', title });
    const [first, second] = host.getSnapshot().course?.episodes ?? [];
    if (!first || !second) throw new Error('缺少课节');
    await host.dispatch({ type: 'open_course_episode', episodeId: first.episodeId });
    const original = host['current'];
    await host.dispatch({ type: 'start_export' });
    await host.dispatch({ type: 'open_course_episode', episodeId: second.episodeId });
    expect(confirmInterruptWork).not.toHaveBeenCalled();
    expect(host.getSnapshot().backgroundWorks[0]?.workDirectory).toBe(original?.workDirectory);
    const next = join(root, 'other-course');
    await host.dispatch({ type: 'create_course', directory: next, title: '另一门课' });
    expect(existsSync(next)).toBe(false);
    expect(original?.disposed).toBe(false);
    confirmInterruptWork.mockResolvedValueOnce('interrupt');
    await host.dispatch({ type: 'close_course' });
    expect(confirmInterruptWork).toHaveBeenCalledTimes(2);
    expect(original?.disposed).toBe(true);
    expect(host.getSnapshot().backgroundWorks).toEqual([]);
    expect(powerSave.activeCount).toBe(0);
  }, options);
});

it('正在录屏即使有空位也先确认，选择留下不会中断导出或建立新目录', async () => {
  const { options } = exporting();
  const captureRunner: NonNullable<HostOptions['captureRunner']> = {
    list: async () => [],
    focusWindow: async () => {},
    start() {
      let finish = () => {};
      const finished = new Promise<void>((resolve) => {
        finish = resolve;
      });
      return { ready: Promise.resolve(), finished, stop: finish, kill: finish };
    },
  };
  await withMediaWork(
    async (host, _directory, root) => {
      await host.dispatch({ type: 'start_export' });
      await host.dispatch({
        type: 'start_capture',
        countdownSeconds: 0,
        windowId: 12,
        windowTitle: '合成窗口',
      });
      const directory = join(root, 'other');
      await host.dispatch({ type: 'create_work', directory, title: '新作品' });
      expect(options.confirmInterruptWork.mock.calls[0]?.[0].reasons).toContain('正在录屏');
      expect(host.getSnapshot().backgroundWorks).toEqual([]);
      expect(host.getSnapshot().capture.status).toBe('recording');
      expect(existsSync(directory)).toBe(false);
      expect(options.exportWork.mock.calls[0]?.[3].signal.aborted).toBe(false);
      await host.dispatch({ type: 'cancel_capture' });
    },
    { ...options, captureRunner },
  );
});

it('满池时自动腾出已完成且无待审卡的后台作品，软链接路径也能命中池中实例', async () => {
  const { options, pending } = exporting();
  await withMediaWork(async (host, directory, root) => {
    const first = host['current'];
    await host.dispatch({ type: 'start_export' });
    const secondDir = join(root, 'second');
    await host.dispatch({ type: 'create_work', directory: secondDir, title: '第二部' });
    const alias = join(root, 'first-link');
    fixtureLink(directory, alias);
    expect(host['ctx'].pool.get(alias)).toBe(first);
    pending.get(directory)?.resolve(join(directory, 'done.mp4'));
    await vi.waitFor(() => expect(host.getSnapshot().backgroundWorks[0]?.status).toBe('completed'));
    await host.dispatch({ type: 'start_export' });
    const thirdDir = join(root, 'third');
    await host.dispatch({ type: 'create_work', directory: thirdDir, title: '第三部' });
    expect(options.confirmInterruptWork).not.toHaveBeenCalled();
    expect(first?.disposed).toBe(true);
    expect(host.getSnapshot().backgroundWorks).toHaveLength(1);
    expect(host.getSnapshot().backgroundWorks[0]?.workDirectory).toBe(
      realpathSync.native(secondDir),
    );
  }, options);
});

it('打开课程、同课节重新定位和拒绝切换各自返回实际结果，关闭仍无返回值', async () => {
  const { options } = exporting();
  await withMediaWork(
    async (host, _directory, root) => {
      const directory = join(root, 'course');
      const course = { opened: true, target: { courseDirectory: directory } };
      expect(await host.dispatch({ type: 'create_course', title: '原课', directory })).toEqual(
        course,
      );
      expect(await host.dispatch({ type: 'open_course', directory })).toEqual(course);
      for (const title of ['第一课', '第二课'])
        await host.dispatch({ type: 'create_course_episode', title });
      const [first, second] = host.getSnapshot().course?.episodes ?? [];
      if (!first || !second) throw Error('缺少课节');
      const open = { type: 'open_course_episode', episodeId: first.episodeId };
      const result = await host.dispatch(open);
      const { view } = host.getSnapshot();
      if (view.status !== 'base') throw Error('缺少第一课');
      expect(result).toEqual({
        opened: true,
        target: { workDirectory: view.workDirectory, workId: view.work.metadata.id },
      });
      await host.dispatch({ type: 'start_export' });
      expect(await host.dispatch({ ...open, seekToTick: 0 })).toEqual(result);
      expect(host.getSnapshot().pendingSeekTick).toBe(0);
      expect(options.confirmInterruptWork).not.toHaveBeenCalled();
      const next = { ...open, episodeId: second.episodeId };
      expect(await host.dispatch(next)).toEqual({ opened: false });
      expect(host.getSnapshot().course?.activeEpisodeId).toBe(first.episodeId);
      options.confirmInterruptWork.mockResolvedValueOnce('interrupt');
      expect(await host.dispatch(next)).toMatchObject({ opened: true });
      expect(host.getSnapshot().course?.activeEpisodeId).toBe(second.episodeId);
      expect(await host.dispatch({ type: 'close_course' })).toBeUndefined();
    },
    { ...options, maxBackgroundWorks: 0 },
  );
});

it('确认框返回前已切走，失效的新建请求明确返回未打开', async () => {
  const { options } = exporting();
  let interrupt = () => {};
  options.confirmInterruptWork
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          interrupt = () => resolve('interrupt');
        }),
    )
    .mockResolvedValueOnce('interrupt');
  await withMediaWork(
    async (host, _directory, root) => {
      await host.dispatch({ type: 'start_export' });
      const directory = join(root, 'late');
      const pending = host.dispatch({ type: 'create_work', title: '迟到', directory });
      await vi.waitFor(() => expect(options.confirmInterruptWork).toHaveBeenCalledOnce());
      expect(await host.dispatch({ type: 'close_work' })).toBeUndefined();
      interrupt();
      expect(await pending).toEqual({ opened: false });
      expect(existsSync(directory)).toBe(false);
    },
    { ...options, maxBackgroundWorks: 0 },
  );
});

it('新建首句按目录和作品 ID 双重校验，只向匹配作品的导演传递正文', async () => {
  await withMediaWork(async (host, workDirectory) => {
    const current = host['current'];
    if (!current) throw Error('缺少测试作品');
    const prompt = vi.spyOn(current.acp, 'prompt').mockResolvedValue(undefined);
    const expectedWork = { workDirectory, workId: current.workId };
    const request = { type: 'send_prompt', text: '剪一段落日', expectedWork };
    for (const patch of [{ workDirectory: join(workDirectory, 'copy') }, { workId: 'replaced' }]) {
      await expect(
        host.dispatch({ ...request, expectedWork: { ...expectedWork, ...patch } }),
      ).rejects.toThrow('作品已切换');
    }
    expect(prompt).not.toHaveBeenCalled();
    expect(await host.dispatch(request)).toBeUndefined();
    expect(prompt).toHaveBeenCalledExactlyOnceWith(request.text, {});
  });
});

it.each([true, false])(
  '后台作品跳过末尾未送达的引导，识别失败回合，当前对话=%s',
  async (active) => {
    await withMediaWork(async (host) => {
      const work = host['current'];
      if (!work) throw Error('缺少作品');
      const { log, repo } = work.editor;
      const id = log.createConversation();
      log.setConversationPrompting(id, true);
      log.beginConversationTurn(id, '开始');
      if (active) log.appendChunk(id, 'text', '已开始回复');
      log.addToConversation(id, 'user', { kind: 'text', text: '补充' });
      if (!active) log.createConversation();
      await host.dispatch({ type: 'close_work' });
      expect(host.getSnapshot().backgroundWorks[0]?.status).toBe('running');
      log.finishConversationTurn(id, 'failed');
      const reads = vi.spyOn(repo.index, 'messages');
      log.setConversationPrompting(id, false);
      expect(host.getSnapshot().backgroundWorks[0]?.status).toBe('failed');
      expect(reads).not.toHaveBeenCalled();
    });
  },
);
