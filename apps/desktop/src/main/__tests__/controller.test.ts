import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
  readFileSync,
  linkSync,
  symlinkSync,
  existsSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, vi } from 'vitest';
import {
  AssetRecordSchema,
  ClipSchema,
  EditProposalSchema,
  TICKS_PER_SECOND,
  type ChatMessage,
  type VideoProxyIndex,
  type VideoProxyState,
} from '@linetest/contracts';
import type { VideoProxyResult } from '../proxy-manager.js';
import { AppConfigStore } from '../config-store.js';
import { WorkbenchHostController } from '../workbench-controller.js';
import { WorkRepository } from '../work-repository.js';
import { basicDomain, coreDomain } from '../ports.js';
import { SessionLog } from '../session-log.js';
import { WorkEditor } from '../work-editor.js';
import {
  applyFixture,
  acceptEdit,
  withMediaWork,
  voiceClip,
  tone,
  currentWork,
} from './media-fixtures.js';
import { stagedIdentity } from '../scene-files.js';

it('桌面偏好在临时配置目录原子替换，落盘后才广播', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-desktop-prefs-')));
  const config = new AppConfigStore(root);
  const legacy = '{"uiTheme":"light"}';
  const previous = join(root, 'previous.json');
  writeFileSync(config.path, legacy);
  linkSync(config.path, previous);
  const host = new WorkbenchHostController({ config });
  const changes = vi.fn(() => config.read().desktopPrefs);
  const unsubscribe = host.subscribe(changes);
  try {
    expect(host.getSnapshot()).toMatchObject({
      appVersion: '0.1.0',
      desktopPrefs: { closeToTray: true },
      updateState: { status: 'idle' },
      skillsState: {
        overridesDir: join(root, 'skills', 'linetest-director'),
        lastReloadedAt: expect.any(String),
        errors: [],
      },
    });
    await host.dispatch({
      type: 'set_desktop_prefs',
      desktopPrefs: {
        closeToTray: false,
        notifications: { onDirectorEvent: false },
        updates: { channel: 'beta', feedUrl: 'https://updates.example.com/linetest' },
      },
    });

    const persisted = config.read();
    expect(persisted).toMatchObject({
      uiTheme: 'light',
      desktopPrefs: {
        closeToTray: false,
        notifications: { enabled: true, onDirectorEvent: false },
        updates: { channel: 'beta', feedUrl: 'https://updates.example.com/linetest' },
      },
    });
    // 旧文件的硬链接仍保留原内容，说明主文件通过替换提交。
    expect(readFileSync(previous, 'utf8')).toBe(legacy);
    expect(readdirSync(root).sort()).toEqual(['config.json', 'previous.json']);
    if (process.platform !== 'win32') expect(statSync(config.path).mode & 0o777).toBe(0o600);
    expect(changes).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ desktopPrefs: persisted.desktopPrefs }),
    );
    expect(changes.mock.results[0]?.value).toEqual(persisted.desktopPrefs);
    expect(host.getSnapshot().desktopPrefs).toEqual(persisted.desktopPrefs);
  } finally {
    unsubscribe();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('缺少系统浏览器或文件管理器时明确报错，保留原配置和技能目录', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-desktop-unavailable-')));
  const config = new AppConfigStore(root);
  const legacy = '{"uiTheme":"light"}';
  writeFileSync(config.path, legacy);
  const url = 'https://github.com/codexiaoke/linetest/releases/tag/v0.2.0';
  const updateFetch = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      Response.json([{ draft: false, prerelease: false, tag_name: 'v0.2.0', html_url: url }]),
    );
  const host = new WorkbenchHostController({ config, updateFetch });
  const write = vi.spyOn(config, 'write');
  const changes = vi.fn();
  const unsubscribe = host.subscribe(changes);
  try {
    await host.dispatch({ type: 'check_for_updates' });
    expect(host.getSnapshot().updateState).toMatchObject({ status: 'available', downloadUrl: url });
    changes.mockClear();
    await expect(host.dispatch({ type: 'open_update_download', url })).rejects.toThrow(
      '未配置系统浏览器打开器',
    );
    await expect(host.dispatch({ type: 'open_skills_directory' })).rejects.toThrow(
      '未配置系统文件管理器',
    );
    expect(write).not.toHaveBeenCalled();
    expect(changes).not.toHaveBeenCalled();
    expect(readFileSync(config.path, 'utf8')).toBe(legacy);
    expect(existsSync(join(root, 'skills'))).toBe(false);
  } finally {
    unsubscribe();
    write.mockRestore();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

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
    applyFixture(host, { type: 'set_aspect_ratio', aspectRatio: '9:16' });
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

it('最近作品与最近课程不设 20 条上限，按最近打开排序且重复打开置顶去重', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-recent-unlimited-')));
  const config = new AppConfigStore(join(root, 'cfg'));
  const host = new WorkbenchHostController({ config });
  const total = 22;
  const workDirs = Array.from({ length: total }, (_, index) =>
    join(root, `work-${String(index).padStart(2, '0')}`),
  );
  const courseDirs = Array.from({ length: total }, (_, index) =>
    join(root, `course-${String(index).padStart(2, '0')}`),
  );
  let reopenedHost: WorkbenchHostController | undefined;
  try {
    for (const [index, directory] of workDirs.entries()) {
      await host.dispatch({ type: 'create_work', title: `合成作品 ${index}`, directory });
    }
    const expectedWorksNewestFirst = [...workDirs].reverse();
    expect(host.getSnapshot().recentWorks.map((entry) => entry.path)).toEqual(
      expectedWorksNewestFirst,
    );
    expect(config.read().recentWorks).toHaveLength(total);

    // 重复打开最早的第 0 个作品，应置顶且总条数不增加、不重复。
    const oldestWork = workDirs[0];
    if (!oldestWork) throw new Error('缺少合成作品路径');
    await host.dispatch({ type: 'open_work', directory: oldestWork });
    const reorderedWorks = [oldestWork, ...expectedWorksNewestFirst.slice(0, -1)];
    expect(host.getSnapshot().recentWorks.map((entry) => entry.path)).toEqual(reorderedWorks);
    expect(config.read().recentWorks.map((entry) => entry.path)).toEqual(reorderedWorks);
    // 第 21 条之后的历史条目同样纳入封面白名单，不会因条数超过 20 被拒绝。
    const tailWork = reorderedWorks.at(-1);
    if (!tailWork) throw new Error('缺少尾部作品路径');
    await expect(host.readProjectCover('work', tailWork)).resolves.toBeNull();

    for (const [index, directory] of courseDirs.entries()) {
      mkdirSync(directory, { recursive: true });
      await host.dispatch({ type: 'create_course', title: `合成课程 ${index}`, directory });
    }
    const expectedCoursesNewestFirst = [...courseDirs].reverse();
    expect(host.getSnapshot().recentCourses.map((entry) => entry.path)).toEqual(
      expectedCoursesNewestFirst,
    );
    expect(config.read().recentCourses).toHaveLength(total);

    // 重复打开最早的第 0 个课程，应置顶且总条数不增加、不重复。
    const oldestCourse = courseDirs[0];
    if (!oldestCourse) throw new Error('缺少合成课程路径');
    await host.dispatch({ type: 'open_course', directory: oldestCourse });
    const reorderedCourses = [oldestCourse, ...expectedCoursesNewestFirst.slice(0, -1)];
    expect(host.getSnapshot().recentCourses.map((entry) => entry.path)).toEqual(reorderedCourses);
    expect(config.read().recentCourses.map((entry) => entry.path)).toEqual(reorderedCourses);
    const tailCourse = reorderedCourses.at(-1);
    if (!tailCourse) throw new Error('缺少尾部课程路径');
    await expect(host.readProjectCover('course', tailCourse)).resolves.toBeNull();

    // 重建宿主重新读取配置时，同样完整保留全部作品与课程记录。
    await host.close();
    reopenedHost = new WorkbenchHostController({ config });
    expect(reopenedHost.getSnapshot().recentWorks.map((entry) => entry.path)).toEqual(
      reorderedWorks,
    );
    expect(reopenedHost.getSnapshot().recentCourses.map((entry) => entry.path)).toEqual(
      reorderedCourses,
    );
  } finally {
    await reopenedHost?.close();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('配音等待中切换作品，取消旧任务且两部作品都不登记迟到素材', async () => {
  let finish: ((value: Uint8Array) => void) | undefined;
  const ttsSynthesizer = vi.fn(
    () =>
      new Promise<Uint8Array>((resolve) => {
        finish = resolve;
      }),
  );
  await withMediaWork(
    async (host, directory, root) => {
      applyFixture(host, { type: 'add_clip', trackId: 'voice', clip: voiceClip('v', '测试。') });
      const generation = expect(
        acceptEdit(host, 'propose_narration', { mode: 'synthesize', clipIds: ['v'] }),
      ).rejects.toThrow('任务已取消');
      await vi.waitFor(() => expect(ttsSynthesizer).toHaveBeenCalledOnce());
      await host.dispatch({
        type: 'create_work',
        directory: join(root, 'other'),
        title: '新作品',
      });
      await generation;
      finish?.(tone());
      expect(currentWork(host).assets).toEqual([]);
      await host.dispatch({ type: 'open_work', directory });
      expect(currentWork(host).assets).toEqual([]);
      await host.dispatch({ type: 'close_work' });
      await expect(host.readAsset('missing')).rejects.toThrow('打开作品');
    },
    { ttsSynthesizer },
  );
});

it('打开和导入视频时串行补生成代理并广播 pending→ready/unavailable，切换作品时取消队列', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-proxy-snap-')));
  const workDir = join(root, 'work');
  const otherDir = join(root, 'other');
  const config = new AppConfigStore(join(root, 'cfg'));
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');

  const gates: Array<{
    assetId: string;
    signal: AbortSignal | undefined;
    resolve: (result: VideoProxyResult) => void;
  }> = [];
  const ensureVideoProxy = vi.fn(
    (
      directory: string,
      asset: { id: string; sha256: string },
      _ffmpegPath?: string,
      signal?: AbortSignal,
    ) =>
      new Promise<VideoProxyResult>((resolve) => {
        gates.push({ assetId: asset.id, signal, resolve });
        void directory;
      }),
  );

  const host = new WorkbenchHostController({ config, ensureVideoProxy });
  const observed: Record<string, VideoProxyState>[] = [];
  const unsubscribe = host.subscribe((snap) => observed.push({ ...snap.videoProxies }));
  try {
    // 1. 先创建作品并登记两个视频，关闭后再打开以验证“打开作品自动后台串行补生成”。
    await host.dispatch({ type: 'create_work', title: '代理快照测试', directory: workDir });
    mkdirSync(join(workDir, 'assets'), { recursive: true });
    writeFileSync(join(workDir, 'assets/a.mp4'), 'video-a');
    writeFileSync(join(workDir, 'assets/b.mp4'), 'video-b');
    const vidA = AssetRecordSchema.parse({
      id: 'vid-a',
      kind: 'video',
      sha256: sha('video-a'),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/a.mp4' },
    });
    const vidB = AssetRecordSchema.parse({
      id: 'vid-b',
      kind: 'video',
      sha256: sha('video-b'),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/b.mp4' },
    });
    applyFixture(host, [
      { type: 'register_asset', asset: vidA },
      { type: 'register_asset', asset: vidB },
    ]);
    await host.dispatch({ type: 'close_work' });
    observed.length = 0;
    gates.length = 0;

    await host.dispatch({ type: 'open_work', directory: workDir });
    // 打开不阻塞，初始快照两项均为 pending，且后台串行只启动第一个视频。
    expect(host.getSnapshot().videoProxies).toEqual({
      'vid-a': { status: 'pending', sourceSha256: vidA.sha256 },
      'vid-b': { status: 'pending', sourceSha256: vidB.sha256 },
    });
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    expect(gates[0]?.assetId).toBe('vid-a');

    // 第一个完成为 ready -> 触发广播 -> 才启动第二个。
    const indexA: VideoProxyIndex = {
      version: 2,
      sourceSha256: vidA.sha256,
      proxySizeBytes: 123,
      sourceWidthPx: 1920,
      sourceHeightPx: 1080,
      ticksPerSecond: TICKS_PER_SECOND,
      sourceFrameTicks: [0, 2000, 4000],
    };
    gates[0]?.resolve({
      status: 'ready',
      proxyPath: join(workDir, '.linetest/proxies/a.720p.mp4'),
      indexPath: join(workDir, '.linetest/proxies/a.index.json'),
      index: indexA,
      reused: false,
    });
    await vi.waitFor(() => expect(host.getSnapshot().videoProxies['vid-a']?.status).toBe('ready'));
    expect(host.getSnapshot().videoProxies['vid-a']).toEqual({
      status: 'ready',
      sourceSha256: vidA.sha256,
      sourceWidthPx: 1920,
      sourceHeightPx: 1080,
      frameCount: 3,
    });
    await expect(host.readVideoProxyIndex('vid-a')).resolves.toEqual(indexA);

    // 第二个启动并变为 unavailable -> 触发广播，读索引被拒绝。
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    expect(gates[1]?.assetId).toBe('vid-b');
    gates[1]?.resolve({ status: 'unavailable', reason: '未找到合规的 LGPL FFmpeg' });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-b']?.status).toBe('unavailable'),
    );
    await expect(host.readVideoProxyIndex('vid-b')).rejects.toThrow('尚未就绪');
    expect(observed.some((snap) => snap['vid-a']?.status === 'pending')).toBe(true);
    expect(observed.some((snap) => snap['vid-a']?.status === 'ready')).toBe(true);
    expect(observed.some((snap) => snap['vid-b']?.status === 'unavailable')).toBe(true);

    // 2. 导入新视频时先广播 pending，切换作品时中止在途任务且不污染新作品。
    const importedPath = join(root, 'imported.mp4');
    writeFileSync(importedPath, 'video-c');
    await host.dispatch({ type: 'import_asset', filePath: importedPath });
    const vidC = currentWork(host).assets.find((item) => item.sha256 === sha('video-c'));
    if (!vidC) throw new Error('未登记导入视频');
    expect(host.getSnapshot().videoProxies[vidC.id]).toEqual({
      status: 'pending',
      sourceSha256: vidC.sha256,
    });
    await vi.waitFor(() => expect(gates).toHaveLength(3));
    const gateC = gates[2];
    expect(gateC?.signal?.aborted).toBe(false);

    await host.dispatch({ type: 'create_work', title: '新作品', directory: otherDir });
    expect(gateC?.signal?.aborted).toBe(true);
    gateC?.resolve({
      status: 'ready',
      proxyPath: join(workDir, '.linetest/proxies/c.720p.mp4'),
      indexPath: join(workDir, '.linetest/proxies/c.index.json'),
      index: { ...indexA, sourceSha256: vidC.sha256 },
      reused: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(host.getSnapshot().videoProxies).toEqual({});
  } finally {
    unsubscribe();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('代理状态对账覆盖撤销重做、runProxy 异常收敛、撤销 update_asset 与修改 FFmpeg 路径重试', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-proxy-reconcile-')));
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');

  const gates: Array<{
    assetId: string;
    sha256: string;
    ffmpegPath: string | undefined;
    resolve: (result: VideoProxyResult) => void;
    reject: (error: unknown) => void;
  }> = [];
  const ensureVideoProxy = vi.fn(
    (_directory: string, asset: { id: string; sha256: string }, ffmpegPath?: string) =>
      new Promise<VideoProxyResult>((resolve, reject) => {
        gates.push({ assetId: asset.id, sha256: asset.sha256, ffmpegPath, resolve, reject });
      }),
  );

  const host = new WorkbenchHostController({ config, ensureVideoProxy });
  try {
    await host.dispatch({ type: 'create_work', title: '代理对账测试', directory: workDir });
    const fileX = join(root, 'x.mp4');
    const fileY = join(root, 'y.mp4');
    writeFileSync(fileX, 'video-x');
    writeFileSync(fileY, 'video-y');

    // 1. 导入 X、导入 Y、撤销 Y、等待队列、重做 Y -> Y 最终进入 ready，绝不卡在 pending
    await host.dispatch({ type: 'import_asset', filePath: fileX });
    await host.dispatch({ type: 'import_asset', filePath: fileY });
    const assetX = currentWork(host).assets.find((item) => item.sha256 === sha('video-x'));
    const assetY = currentWork(host).assets.find((item) => item.sha256 === sha('video-y'));
    if (!assetX || !assetY) throw new Error('未登记导入视频 X/Y');

    await vi.waitFor(() => expect(gates).toHaveLength(1));
    expect(gates[0]?.assetId).toBe(assetX.id);

    await host.dispatch({ type: 'undo' });
    expect(host.getSnapshot().videoProxies[assetY.id]).toBeUndefined();

    // 放行 X，队列继续处理（原 Y 任务因素材不存在而提前退出，不会启动 ensureVideoProxy）
    gates[0]?.resolve({
      status: 'ready',
      proxyPath: join(workDir, '.linetest/proxies/x.720p.mp4'),
      indexPath: join(workDir, '.linetest/proxies/x.index.json'),
      index: {
        version: 2,
        sourceSha256: assetX.sha256,
        proxySizeBytes: 64,
        sourceWidthPx: 1920,
        sourceHeightPx: 1080,
        ticksPerSecond: TICKS_PER_SECOND,
        sourceFrameTicks: [0, 2000],
      },
      reused: false,
    });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies[assetX.id]?.status).toBe('ready'),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(gates).toHaveLength(1);

    // 重做 Y -> 对账将 Y 重新入队，最终变为 ready
    await host.dispatch({ type: 'redo' });
    expect(host.getSnapshot().videoProxies[assetY.id]).toEqual({
      status: 'pending',
      sourceSha256: assetY.sha256,
    });
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    expect(gates[1]?.assetId).toBe(assetY.id);
    gates[1]?.resolve({
      status: 'ready',
      proxyPath: join(workDir, '.linetest/proxies/y.720p.mp4'),
      indexPath: join(workDir, '.linetest/proxies/y.index.json'),
      index: {
        version: 2,
        sourceSha256: assetY.sha256,
        proxySizeBytes: 64,
        sourceWidthPx: 1280,
        sourceHeightPx: 720,
        ticksPerSecond: TICKS_PER_SECOND,
        sourceFrameTicks: [0, 2000],
      },
      reused: false,
    });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies[assetY.id]?.status).toBe('ready'),
    );

    // 2. update_asset 更换 sha256 后 runProxy 抛错（含本机路径）-> 条目变为 failed 且原因不含路径；
    //    随后撤销 update_asset 回到旧 sha256 -> 对账重新入队
    const updatedSha = sha('video-y-v2');
    applyFixture(host, { type: 'update_asset', asset: { ...assetY, sha256: updatedSha } });
    await vi.waitFor(() => expect(gates).toHaveLength(3));
    expect(gates[2]?.sha256).toBe(updatedSha);
    gates[2]?.reject(new Error(`编码崩溃: ${workDir}/secret.mp4`));
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies[assetY.id]?.status).toBe('failed'),
    );
    const failedState = host.getSnapshot().videoProxies[assetY.id];
    if (failedState?.status !== 'failed') throw new Error('预期 failed 状态');
    expect(failedState.reason).not.toContain(workDir);
    expect(failedState.reason).not.toMatch(/[/\\]/);

    // 撤销 update_asset，Y 的 sha256 回到旧值 -> 对账重新入队
    await host.dispatch({ type: 'undo' });
    await vi.waitFor(() => expect(gates).toHaveLength(4));
    expect(gates[3]?.assetId).toBe(assetY.id);
    expect(gates[3]?.sha256).toBe(assetY.sha256);
    gates[3]?.resolve({ status: 'unavailable', reason: '未找到合规的 LGPL FFmpeg' });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies[assetY.id]?.status).toBe('unavailable'),
    );

    // 3. 修改 FFmpeg 路径后，unavailable 条目被清理并自动重新入队
    await host.dispatch({ type: 'set_ffmpeg_path', path: '/opt/lgpl/ffmpeg' });
    expect(host.getSnapshot().videoProxies[assetY.id]?.status).toBe('pending');
    await vi.waitFor(() => expect(gates).toHaveLength(5));
    expect(gates[4]?.assetId).toBe(assetY.id);
    expect(gates[4]?.ffmpegPath).toBe('/opt/lgpl/ffmpeg');
    gates[4]?.resolve({
      status: 'ready',
      proxyPath: join(workDir, '.linetest/proxies/y.720p.mp4'),
      indexPath: join(workDir, '.linetest/proxies/y.index.json'),
      index: {
        version: 2,
        sourceSha256: assetY.sha256,
        proxySizeBytes: 64,
        sourceWidthPx: 1280,
        sourceHeightPx: 720,
        ticksPerSecond: TICKS_PER_SECOND,
        sourceFrameTicks: [0, 2000],
      },
      reused: false,
    });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies[assetY.id]?.status).toBe('ready'),
    );
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('WorkEditor 构造期间同步触发 onEditorChanged 不抛 ReferenceError，且非试看状态对账不多调 editor.view', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-editor-tdz-')));
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  let callbackInvokedInCtor = false;
  let createdViewSpy: ReturnType<typeof vi.spyOn> | undefined;

  const host = new WorkbenchHostController({
    config,
    ensureVideoProxy: async () => ({ status: 'unavailable', reason: '无 FFmpeg' }),
    createWorkEditor: (...args) => {
      // 在 WorkEditor 实例赋值回外层变量之前同步触发 onEditorChanged，验证无暂时性死区 ReferenceError。
      const onChanged = args[3];
      onChanged();
      callbackInvokedInCtor = true;
      const instance = new WorkEditor(...args);
      createdViewSpy = vi.spyOn(instance, 'view');
      return instance;
    },
  });

  try {
    await host.dispatch({
      type: 'create_work',
      title: '构造回调与对账开销测试',
      directory: workDir,
    });
    expect(callbackInvokedInCtor).toBe(true);
    expect(host.getSnapshot().view.status).toBe('base');

    // 非试看状态下通过登记素材触发对账（不订阅快照广播），不应额外调用 editor.view()
    if (!createdViewSpy) throw new Error('未捕获 WorkEditor.view spy');
    createdViewSpy.mockClear();
    const asset = AssetRecordSchema.parse({
      id: 'vid-no-view',
      kind: 'video',
      sha256: createHash('sha256').update('no-view').digest('hex'),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/no-view.mp4' },
    });
    applyFixture(host, { type: 'register_asset', asset });
    expect(createdViewSpy).toHaveBeenCalledTimes(0);

    // 单独调用一次 getSnapshot 只调用 1 次 editor.view()（不再被 videoProxiesSnapshot 二次调用）
    host.getSnapshot();
    expect(createdViewSpy).toHaveBeenCalledTimes(1);
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('入队后修改 FFmpeg 路径使已排队任务采用新路径；撤销重做与试看反复切换不重复入队', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-proxy-n9-n10-')));
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');

  const gates: Array<{
    assetId: string;
    ffmpegPath: string | undefined;
    resolve: (result: VideoProxyResult) => void;
  }> = [];
  const ensureVideoProxy = vi.fn(
    (_dir: string, asset: { id: string; sha256: string }, ffmpegPath?: string) =>
      new Promise<VideoProxyResult>((resolve) => {
        gates.push({ assetId: asset.id, ffmpegPath, resolve });
      }),
  );

  const previewVid = AssetRecordSchema.parse({
    id: 'vid-preview-only',
    kind: 'video',
    sha256: sha('video-preview-only'),
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/preview.mp4' },
  });
  // 模拟类似配音草稿的试看投影：仅在投影包含该待审视频片段的修改卡时将其注入试看 work.assets。
  const domainWithPreviewVideo = {
    ...coreDomain,
    propose: (
      work: Parameters<typeof coreDomain.propose>[0],
      proposal: Parameters<typeof coreDomain.propose>[1],
    ) => {
      const hasPreviewClip = proposal.commands.some(
        (cmd) =>
          cmd.type === 'add_clip' &&
          cmd.clip.takes.some(
            (take) => take.payload.kind === 'media' && take.payload.assetId === previewVid.id,
          ),
      );
      const nextWork =
        hasPreviewClip && !work.assets.some((a) => a.id === previewVid.id)
          ? { ...work, assets: [...work.assets, previewVid] }
          : work;
      return coreDomain.propose(nextWork, proposal);
    },
    apply: (
      work: Parameters<typeof coreDomain.apply>[0],
      commands: Parameters<typeof coreDomain.apply>[1],
      options?: Parameters<typeof coreDomain.apply>[2],
    ) => {
      const hasPreviewClip = commands.some(
        (cmd) =>
          cmd.type === 'add_clip' &&
          cmd.clip.takes.some(
            (take) => take.payload.kind === 'media' && take.payload.assetId === previewVid.id,
          ),
      );
      const nextWork =
        hasPreviewClip && !work.assets.some((a) => a.id === previewVid.id)
          ? { ...work, assets: [...work.assets, previewVid] }
          : work;
      return coreDomain.apply(nextWork, commands, options);
    },
  };

  let editorRef: WorkEditor | undefined;
  const host = new WorkbenchHostController({
    config,
    domain: domainWithPreviewVideo,
    ensureVideoProxy,
    createWorkEditor: (...args) => {
      editorRef = new WorkEditor(...args);
      return editorRef;
    },
  });

  const makeReady = (assetId: string, sourceSha256: string): VideoProxyResult => ({
    status: 'ready',
    proxyPath: join(workDir, `.linetest/proxies/${assetId}.720p.mp4`),
    indexPath: join(workDir, `.linetest/proxies/${assetId}.index.json`),
    index: {
      version: 2,
      sourceSha256,
      proxySizeBytes: 128,
      sourceWidthPx: 1920,
      sourceHeightPx: 1080,
      ticksPerSecond: TICKS_PER_SECOND,
      sourceFrameTicks: [0, 2000],
    },
    reused: false,
  });

  try {
    await host.dispatch({ type: 'create_work', title: 'N9 与 N10 测试', directory: workDir });
    const vidA = AssetRecordSchema.parse({
      id: 'vid-a',
      kind: 'video',
      sha256: sha('video-a'),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/a.mp4' },
    });
    const vidB = AssetRecordSchema.parse({
      id: 'vid-b',
      kind: 'video',
      sha256: sha('video-b'),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/b.mp4' },
    });

    // 1. N9：A 与 B 先后入队，A 执行期间修改 FFmpeg 路径 -> B 开始执行时使用新路径
    applyFixture(host, { type: 'register_asset', asset: vidA });
    applyFixture(host, { type: 'register_asset', asset: vidB });
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    expect(gates[0]?.assetId).toBe('vid-a');
    expect(gates[0]?.ffmpegPath).toBeUndefined();

    await host.dispatch({ type: 'set_ffmpeg_path', path: '/custom/lgpl/ffmpeg-v2' });
    gates[0]?.resolve(makeReady('vid-a', vidA.sha256));
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    expect(gates[1]?.assetId).toBe('vid-b');
    expect(gates[1]?.ffmpegPath).toBe('/custom/lgpl/ffmpeg-v2');
    gates[1]?.resolve(makeReady('vid-b', vidB.sha256));
    await vi.waitFor(() => expect(host.getSnapshot().videoProxies['vid-b']?.status).toBe('ready'));

    // 2. N10（撤销再重做）：B 已就绪 -> 撤销 B（快照不输出 B）-> 重做 B（直接复用原 ready 条目，不重复入队）
    await host.dispatch({ type: 'undo' });
    expect(host.getSnapshot().videoProxies['vid-b']).toBeUndefined();
    await host.dispatch({ type: 'redo' });
    expect(host.getSnapshot().videoProxies['vid-b']?.status).toBe('ready');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ensureVideoProxy).toHaveBeenCalledTimes(2);

    // 3. N10（试看结束后再次试看同一修改卡中的视频素材）：仅首次试看入队，再次试看不重复入队
    if (!editorRef) throw new Error('未捕获 WorkEditor');
    const mainTrack = currentWork(host).tracks.find((t) => t.kind === 'main');
    if (!mainTrack) throw new Error('缺少主画面轨道');
    const card = editorRef.propose(
      EditProposalSchema.parse({
        summary: '添加待审视频片段',
        commands: [
          {
            type: 'add_clip',
            trackId: mainTrack.id,
            clip: ClipSchema.parse({
              id: 'clip-preview-vid',
              title: '待审视频',
              range: { startTick: 0, endTick: 60_000 },
              activeTakeId: 't1',
              takes: [
                {
                  id: 't1',
                  label: '原件',
                  payload: { kind: 'media', assetId: previewVid.id, stream: 'visual' },
                },
              ],
            }),
          },
        ],
      }),
      { requireReview: true },
    );
    // 未试看前不入队
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ensureVideoProxy).toHaveBeenCalledTimes(2);

    // 首次试看 -> 入队生成代理并就绪
    await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'preview' });
    await vi.waitFor(() => expect(gates).toHaveLength(3));
    expect(gates[2]?.assetId).toBe('vid-preview-only');
    gates[2]?.resolve(makeReady('vid-preview-only', previewVid.sha256));
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-preview-only']?.status).toBe('ready'),
    );

    // 结束试看 -> 快照不再输出待审视频，但内部保留条目
    await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'end_preview' });
    expect(host.getSnapshot().videoProxies['vid-preview-only']).toBeUndefined();

    // 再次试看同一卡 -> 立刻为 ready 且不再重复调用 ensureVideoProxy
    await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'preview' });
    expect(host.getSnapshot().videoProxies['vid-preview-only']?.status).toBe('ready');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ensureVideoProxy).toHaveBeenCalledTimes(3);
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('工作台单条与批量命令均拒绝直接编辑，拒绝夹带改路径的素材授权，整批不落盘', async () => {
  await withMediaWork(async (host) => {
    const initial = currentWork(host);
    const note = {
      type: 'add_annotation',
      annotation: { id: 'note', text: '标记', atTick: 0, status: 'open' },
    };
    for (const command of [
      { type: 'set_variable', variable: { id: 'p', label: '售价', value: 123 } },
      {
        type: 'set_cut',
        cut: { id: 'x', title: '短版', segments: [{ startTick: 0, endTick: 1 }] },
      },
      { type: 'set_aspect_ratio', aspectRatio: '9:16' },
      { type: 'edit_take', clipId: 'clip', takeId: 'take', text: '改字' },
    ]) {
      await expect(host.dispatch({ type: 'command', command })).rejects.toThrow(/修改卡/);
      await expect(host.dispatch({ type: 'commands', commands: [note, command] })).rejects.toThrow(
        /修改卡/,
      );
    }
    // 禁止通过工作台直接插片绕过修改卡引入新的自定义画面路径。
    await expect(
      host.dispatch({
        type: 'command',
        command: {
          type: 'add_clip',
          trackId: 'main',
          clip: {
            id: 'unverified-scene',
            title: '未审阅画面',
            range: { startTick: 0, endTick: 60_000 },
            activeTakeId: 't1',
            takes: [
              {
                id: 't1',
                label: '方案 A',
                payload: { kind: 'custom_scene', path: 'scenes/unverified.ts', props: {} },
              },
            ],
            cues: [],
            effects: [],
            provenance: [],
            locks: { locked: false, elementIds: [] },
          },
        },
      }),
    ).rejects.toThrow(/修改卡/);
    expect(currentWork(host)).toStrictEqual(initial);
    const asset = {
      id: 'a',
      kind: 'image' as const,
      sha256: 'a'.repeat(64),
      location: { kind: 'archived' as const, path: 'assets/a.png' },
      licenseStatus: 'unconfirmed' as const,
    };
    applyFixture(host, { type: 'register_asset', asset });
    const grant = { type: 'update_asset', asset: { ...asset, licenseStatus: 'owned' } };
    await expect(
      host.dispatch({
        type: 'command',
        command: {
          ...grant,
          asset: { ...grant.asset, location: { kind: 'archived', path: 'assets/b.png' } },
        },
      }),
    ).rejects.toThrow(/授权/);
    await host.dispatch({ type: 'commands', commands: [note, grant] });
    expect(currentWork(host).assets).toEqual([grant.asset]);
  });
});

it('拖入内置包装模板、底乐与音效可原子归档入轨并支持撤销', async () => {
  await withMediaWork(async (host) => {
    await host.dispatch({
      type: 'insert_scene_template',
      templateId: 'overlay_vlog_title',
      startTick: 0,
    });
    const overlayTrack = currentWork(host).tracks.find((t) => t.kind === 'overlay');
    expect(overlayTrack?.clips).toHaveLength(1);
    expect(overlayTrack?.clips[0]?.takes[0]?.payload).toMatchObject({
      kind: 'custom_scene',
      templateId: 'overlay_vlog_title',
    });

    await host.dispatch({ type: 'insert_bgm_preset', presetId: 'cosmic_pad', startTick: 0 });
    await host.dispatch({ type: 'insert_sfx', sfxId: 'pop', startTick: 60_000 });
    const audioClips = currentWork(host)
      .tracks.filter((t) => t.kind === 'audio')
      .flatMap((t) => t.clips);
    expect(audioClips.map((c) => c.title)).toEqual(['宇宙氛围', '音效 · 弹出气泡']);

    await host.dispatch({ type: 'undo' });
    const afterUndoAudio = currentWork(host)
      .tracks.filter((t) => t.kind === 'audio')
      .flatMap((t) => t.clips);
    expect(afterUndoAudio).toHaveLength(1);
  });
});

it('输入框拖入本地图片、文稿与软链文件无需文件夹授权即可直接入库与附带', async () => {
  await withMediaWork(async (host, _dir, root) => {
    const imgPath = join(root, 'cover.png');
    const docPath = join(root, 'script.md');
    const linkPath = join(root, 'cover-link.png');
    writeFileSync(imgPath, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    writeFileSync(docPath, '# 分镜脚本\n第一幕开场');
    symlinkSync(imgPath, linkPath);

    const res = await host.intakeComposerFiles({ paths: [linkPath, docPath] });
    expect(res.skipped).toEqual([]);
    expect(res.folders).toEqual([]);
    expect(res.assets).toHaveLength(1);
    expect(res.assets[0]?.kind).toBe('image');
    expect(res.documents).toEqual([
      { name: 'script.md', text: '# 分镜脚本\n第一幕开场', bytes: expect.any(Number) },
    ]);
    expect(currentWork(host).assets).toHaveLength(1);
  });
});
