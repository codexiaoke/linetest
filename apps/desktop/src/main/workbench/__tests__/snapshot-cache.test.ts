import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  EditProposalSchema,
  WorkbenchSnapshotSchema,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { applyFixture, withMediaWork } from '../../__tests__/fixtures/media-fixtures.js';
import * as workDomain from '../../domains/work/index.js';
import { warmTemplateThumbnails } from '../handlers/template-thumbnails.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function deepFrozen(value: unknown): boolean {
  return (
    value === null ||
    typeof value !== 'object' ||
    (Object.isFrozen(value) && Object.values(value).every(deepFrozen))
  );
}

const changeAspect = { type: 'set_aspect_ratio', aspectRatio: '9:16' } as const;

it('聊天流只广播会话，制卡、试看、接受和编辑仍对账，重复取景不再解算时间轴', async () => {
  await withMediaWork(async (host) => {
    const opened = host['current'];
    assert(opened);
    const { editor } = opened;
    const proxies = vi.spyOn(opened.mediaSession, 'reconcileVideoProxies');
    const analysis = vi.spyOn(opened.analysis, 'reconcile');
    const resolve = vi.spyOn(editor.domain, 'resolve');
    const broadcast = vi.fn<(snapshot: WorkbenchSnapshot) => void>();
    host.subscribe(broadcast);
    const base = editor.view();
    editor.log.chunk('text', '第一段');
    editor.log.chunk('text', '第二段');
    editor.log.upsertToolCall({ toolCallId: 'test', title: '查找' });
    editor.log.setPlan([{ content: '计划', status: 'in_progress' }]);
    editor.log.setQueuedSteerCount(1);
    editor.log.setUsage(undefined);
    expect(broadcast).toHaveBeenCalledTimes(6);
    expect(proxies).not.toHaveBeenCalled();
    expect(analysis).not.toHaveBeenCalled();
    expect(editor.view()).toBe(base);
    expect(resolve).not.toHaveBeenCalled();

    const card = editor.propose(
      EditProposalSchema.parse({ summary: '竖屏', commands: [changeAspect] }),
      { requireReview: true },
    );
    expect(proxies).toHaveBeenCalledTimes(1);
    expect(analysis).toHaveBeenCalledTimes(1);
    await host.dispatch({ type: 'review_card', action: 'preview', cardId: card.cardId });
    expect(proxies).toHaveBeenCalledTimes(2);
    const preview = editor.view();
    expect(preview.status).toBe('preview');
    const shown = host.getSnapshot().view;
    expect(shown).toMatchObject({ status: 'preview', baseDurationTicks: 0 });
    resolve.mockClear();
    editor.log.chunk('text', '试看中');
    expect(editor.view()).toBe(preview);
    expect(host.getSnapshot().view).toBe(shown);
    expect(resolve).not.toHaveBeenCalled();

    editor.review(card.cardId, 'accept');
    expect(analysis).toHaveBeenCalledTimes(3);
    expect(editor.view()).not.toBe(preview);
    expect(editor.view().work.aspectRatio).toBe('9:16');
    editor.withdraw(card.cardId, '撤销试验');
    expect(proxies).toHaveBeenCalledTimes(4);
    applyFixture(host, { type: 'set_aspect_ratio', aspectRatio: '16:9' });
    expect(analysis).toHaveBeenCalledTimes(5);
    expect(proxies).toHaveBeenLastCalledWith(false);
    expect(analysis).toHaveBeenLastCalledWith(editor.repo.work.assets);
  });
});

it('授权摘要只在输入变化或过期后扫描，封面跟随版本和作品切换', async () => {
  await withMediaWork(async (host, directory, root) => {
    const folder = join(root, '素材');
    const library = join(root, '全局');
    mkdirSync(folder);
    mkdirSync(library);
    writeFileSync(join(folder, '稿件.md'), '文字');
    writeFileSync(join(library, '画面.png'), '合成');
    const scan = vi.spyOn(workDomain, 'summarizeAuthorizedFolders');
    const cover = vi.spyOn(host['ctx'].covers, 'hasCustomCover');
    const initial = host.getSnapshot();
    const added = await host.intakeComposerFiles({ paths: [folder] });
    const linked = host.getSnapshot();
    expect(linked.authorizedFolders).toEqual(added.folders);
    expect(linked.authorizedFolders?.[0]?.docCount).toBe(1);
    scan.mockClear();
    const unsubscribe = host.subscribe(() => {});
    for (let i = 0; i < 50; i++) host['current']?.editor.log.chunk('text', '流');
    unsubscribe();
    expect(scan).not.toHaveBeenCalled();
    expect(cover).toHaveBeenCalledOnce();
    expect(host.getSnapshot().authorizedFolders).toBe(linked.authorizedFolders);

    await host.dispatch({ type: 'remove_authorized_folder', folderId: added.folders[0]?.id });
    expect(host.getSnapshot().authorizedFolders).toEqual([]);
    writeFileSync(
      join(directory, '.linetest/authorized-folders.json'),
      JSON.stringify({
        folders: [{ id: 'external', name: '外部', path: folder }],
      }),
    );
    expect(host.getSnapshot().authorizedFolders?.[0]?.id).toBe('external');
    await host.dispatch({
      type: 'configure_plugin',
      pluginId: 'local_media_library',
      enabled: true,
      settings: { libraryDir: library },
    });
    expect(host.getSnapshot().authorizedFolders).toMatchObject([
      { id: 'external' },
      { source: 'library', mediaCount: 1 },
    ]);
    await host.dispatch({
      type: 'configure_plugin',
      pluginId: 'local_media_library',
      enabled: true,
      settings: { libraryDir: folder },
    });
    expect(host.getSnapshot().authorizedFolders).toHaveLength(1);
    writeFileSync(join(folder, '新稿.md'), '文字');
    vi.useFakeTimers({ toFake: ['Date'] });
    host['current']?.editor.log.setPrompting(true);
    vi.advanceTimersByTime(11_000);
    expect(host.getSnapshot().authorizedFolders?.[0]?.docCount).toBe(1);
    host['current']?.editor.log.setPrompting(false);
    expect(host.getSnapshot().authorizedFolders?.[0]?.docCount).toBe(2);
    vi.useRealTimers();

    cover.mockReturnValueOnce(true);
    host['ctx'].coverRevision++;
    const next = host.getSnapshot();
    expect(next.coverRevision).toBe(initial.coverRevision + 1);
    expect(next.currentWorkHasCustomCover).toBe(true);
    expect(deepFrozen(next)).toBe(true);
    await host.dispatch({ type: 'create_work', title: '切换', directory: join(root, 'second') });
    expect(host.getSnapshot().currentWorkHasCustomCover).toBe(false);
    expect(host.getSnapshot().authorizedFolders).toMatchObject([{ source: 'library' }]);
  });
});

it('快照保留契约默认值和深冻结，流式消息、模板、模型与宿主字段独立刷新', async () => {
  await withMediaWork(async (host) => {
    const ctx = host['ctx'];
    const editor = ctx.current?.editor;
    assert(editor);
    const original = host.getSnapshot();
    expect(original).toStrictEqual(WorkbenchSnapshotSchema.parse(original));
    expect(deepFrozen(original)).toBe(true);
    const modelScan = vi.spyOn(ctx.localModels, 'librarySnapshot');
    const repeated = host.getSnapshot();
    for (const key of [
      'templates',
      'view',
      'jobs',
      'recentWorks',
      'recentCourses',
      'plugins',
      'speechProfiles',
      'authorizedFolders',
      'localModels',
      'session',
    ] as const) {
      expect(repeated[key]).toBe(original[key]);
    }
    editor.log.startTurn('问');
    editor.log.chunk('text', '一');
    const first = host.getSnapshot();
    editor.log.chunk('text', '二');
    const second = host.getSnapshot();
    expect(second.templates).toBe(original.templates);
    expect(second.view).toBe(original.view);
    expect(second.session.messages[0]).toBe(first.session.messages[0]);
    expect(second.session.configOptions).toBe(first.session.configOptions);
    expect(second.session.messages[1]?.items[0]).toMatchObject({ text: '一二' });
    expect(first.session.messages[1]?.items[0]).toMatchObject({ text: '一' });
    expect(deepFrozen(second)).toBe(true);
    expect(modelScan).not.toHaveBeenCalled();
    await ctx.refreshTemplates();
    const updated = host.getSnapshot();
    expect(updated.templates).not.toBe(original.templates);
    expect(updated.templates.components.length).toBeGreaterThan(0);
    expect(updated.session).toBe(second.session);
    expect(deepFrozen(updated)).toBe(true);
    expect(updated).toStrictEqual(WorkbenchSnapshotSchema.parse(updated));
    const templates = vi.spyOn(WorkbenchSnapshotSchema.in.shape.templates, 'parse');
    const view = vi.spyOn(WorkbenchSnapshotSchema.in.shape.view, 'parse');
    const project = vi.spyOn(editor, 'reviewSession');
    for (let i = 0; i < 20; i++) {
      editor.repo.index.saveJob({
        id: 'job',
        title: '渲染',
        kind: 'export',
        state: { status: 'running', progress: i / 20 },
      });
      const next = host.getSnapshot();
      expect(next.jobs[0]?.state).toEqual({ status: 'running', progress: i / 20 });
      expect(next.session).toBe(updated.session);
      expect(next.templates).toBe(updated.templates);
    }
    expect(templates).not.toHaveBeenCalled();
    expect(view).not.toHaveBeenCalled();
    expect(project).not.toHaveBeenCalled();
    expect(updated.jobs).toEqual([]);
    ctx.localModelsSnapshot = { ...ctx.localModelsSnapshot, runtimeAvailable: true };
    ctx.updateState = { status: 'checking' };
    ctx.templateNotice = '新模板';
    expect(host.getSnapshot()).toMatchObject({
      localModels: { runtimeAvailable: true },
      updateState: { status: 'checking' },
      templateNotice: '新模板',
    });
    ctx.templateNotice = undefined;
    expect(host.getSnapshot()).not.toHaveProperty('templateNotice');
    ctx.coverRevision = -1;
    expect(() => host.getSnapshot()).toThrow();
    ctx.coverRevision = 0;
  });
});

it('课节流式广播复用课程，编辑课节和主动扫描立即刷新', async () => {
  await withMediaWork(async (host, _, root) => {
    await host.dispatch({ type: 'create_course', directory: join(root, 'course'), title: '课程' });
    await host.dispatch({ type: 'create_course_episode', title: '第一课' });
    const episode = host.getSnapshot().course?.course.episodes[0];
    assert(episode);
    await host.dispatch({ type: 'open_course_episode', episodeId: episode.id });
    const first = host.getSnapshot();
    const read = vi.spyOn(host['ctx'].course, 'snapshot');
    host['current']?.editor.log.chunk('text', '制作');
    expect(host.getSnapshot().course).toBe(first.course);
    expect(read).not.toHaveBeenCalled();
    applyFixture(host, changeAspect);
    host.getSnapshot();
    expect(read).toHaveBeenCalledOnce();
    await host.dispatch({ type: 'scan_course_provenance' });
    expect(host.getSnapshot().course?.lastScannedAt).toBeDefined();
  });
});

it('缩略图等待前台对话及导出，每张之间让步，退出立即结束等待', async () => {
  await withMediaWork(
    async (host) => {
      const ctx = host['ctx'];
      const current = ctx.current;
      assert(current);
      await ctx.refreshTemplates();
      const render = vi.spyOn(ctx.templateThumbnails, 'getOrRender').mockResolvedValue(undefined);
      vi.useFakeTimers();
      current.editor.log.setPrompting(true);
      const warming = warmTemplateThumbnails(ctx);
      await vi.advanceTimersByTimeAsync(300);
      expect(render).not.toHaveBeenCalled();
      const task = current.queue.enqueue(
        { kind: 'export', title: '导出' },
        async (signal) =>
          new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve())),
      );
      current.editor.log.setPrompting(false);
      await vi.advanceTimersByTimeAsync(300);
      expect(render).not.toHaveBeenCalled();
      current.queue.cancel(task.id);
      await vi.advanceTimersToNextTimerAsync();
      expect(render).toHaveBeenCalledOnce();
      await vi.advanceTimersToNextTimerAsync();
      expect(render).toHaveBeenCalledTimes(2);
      ctx.shutdown.abort();
      await warming;
      expect(render).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
      vi.useRealTimers();
    },
    { renderTemplateThumbnail: async () => undefined },
  );
});
