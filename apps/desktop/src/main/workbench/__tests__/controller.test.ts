import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
  readFileSync,
  linkSync,
  existsSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { fixtureLink } from '../../domains/__tests__/fixture-link.js';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, vi } from 'vitest';
import { ClipSchema, EditProposalSchema, type ChatMessage } from '@linetest/contracts';
import { AppConfigStore } from '../../infra/config/config-store.js';
import { WorkbenchHostController } from '../workbench-controller.js';
import { WorkRepository } from '../../domains/work/storage/work-repository.js';
import { basicDomain } from '../../infra/ports.js';
import { SessionLog } from '../../domains/work/storage/session-log.js';
import { WorkEditor } from '../../domains/work/editor/work-editor.js';
import {
  applyFixture,
  acceptEdit,
  withMediaWork,
  voiceClip,
  tone,
  currentWork,
} from '../../__tests__/fixtures/media-fixtures.js';
import { stagedIdentity } from '../../infra/media/scene-files.js';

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
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-ipc-')));
  const directory = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const chooseDirectory = vi.fn(async () => directory);
  const host = new WorkbenchHostController({
    config,
    chooseDirectory,
    systemTheme: () => 'light',
    exportWork: async (work, _workDirectory, preset, { outputPath, signal, progress }) => {
      signal.throwIfAborted();
      progress?.(0.5);
      if (!outputPath) throw Error('测试缺少输出路径');
      writeFileSync(outputPath, JSON.stringify([work.aspectRatio, preset.format]));
      return outputPath;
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
    const editor = new WorkEditor({
      repo,
      log: new SessionLog(repo.index, () => {}),
      domain: basicDomain,
      changed: () => {},
    });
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
  const work = basicDomain.create('恢复', '16:9');
  const next = { ...work, aspectRatio: '9:16' as const };
  const name = 'scenes/.staging/demo.ts';
  const staged = join(root, name);
  const published = join(root, 'scenes/demo.ts');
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
        acceptEdit(host, 'speak_narration', { synthesize: true, clipIds: ['v'] }),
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
    const original = join(root, 'original');
    mkdirSync(original);
    const imgPath = join(original, 'cover.png');
    const docPath = join(root, 'script.md');
    const linkDir = join(root, 'linked');
    const linkPath = join(linkDir, 'cover.png');
    writeFileSync(imgPath, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    writeFileSync(docPath, '# 分镜脚本\n第一幕开场');
    fixtureLink(original, linkDir, 'dir');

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

it('指定不存在或为空的文件夹时直接创建，已有作品禁止覆盖或嵌套', async () => {
  await withMediaWork(async (host, directory, root) => {
    expect(existsSync(join(directory, 'linetest.json'))).toBe(true);
    const empty = join(root, 'empty');
    mkdirSync(empty);
    await host.dispatch({ type: 'create_work', title: '新片', directory: empty });
    expect(host.getSnapshot().view).toMatchObject({ workDirectory: empty });
    const manifest = join(empty, 'linetest.json');
    const original = readFileSync(manifest, 'utf8');
    await expect(
      host.dispatch({ type: 'create_work', title: '另一部', directory: empty }),
    ).rejects.toThrow('目录已有作品');
    expect(readFileSync(manifest, 'utf8')).toBe(original);
    expect(existsSync(join(empty, '另一部'))).toBe(false);
  });
});

it('非空保存位置按片名创建子目录，清洗路径字符并跳过同名文件和目录', async () => {
  await withMediaWork(async (host, _, root) => {
    const directory = join(root, 'library');
    mkdirSync(directory);
    writeFileSync(join(directory, '.hidden'), '保留');
    const request = { type: 'create_work', title: '海边/日出', directory } as const;
    await host.dispatch(request);
    const first = join(directory, '海边-日出');
    expect(host.getSnapshot().view).toMatchObject({ workDirectory: first });
    const original = readFileSync(join(first, 'linetest.json'), 'utf8');
    writeFileSync(join(directory, '海边-日出-2'), '同名文件');
    await host.dispatch(request);
    expect(host.getSnapshot().view).toMatchObject({
      workDirectory: join(directory, '海边-日出-3'),
    });
    expect(readFileSync(join(first, 'linetest.json'), 'utf8')).toBe(original);
    expect(readFileSync(join(directory, '海边-日出-2'), 'utf8')).toBe('同名文件');
    expect(readFileSync(join(directory, '.hidden'), 'utf8')).toBe('保留');
    expect(readdirSync(directory).sort()).toEqual([
      '.hidden',
      '海边-日出',
      '海边-日出-2',
      '海边-日出-3',
    ]);
  });
});

it('选到非空的临时目录时先确认，再按作品名创建子目录', async () => {
  const chooseDirectory = vi.fn<() => Promise<string>>();
  const confirmTemporaryLocation = vi.fn(async () => 'proceed' as const);
  await withMediaWork(
    async (host, _, root) => {
      chooseDirectory.mockResolvedValueOnce(root);
      await host.dispatch({ type: 'create_work', title: '第二部' });
      expect(confirmTemporaryLocation).toHaveBeenCalledExactlyOnceWith(root);
      expect(host.getSnapshot().view).toMatchObject({ workDirectory: join(root, '第二部') });
      expect(existsSync(join(root, 'linetest.json'))).toBe(false);
    },
    { chooseDirectory, confirmTemporaryLocation },
  );
});
