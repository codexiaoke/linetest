import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { UNTITLED_WORK_TITLE, VideoToolSchemas } from '@linetest/contracts';
import {
  acceptCardRequest,
  callDirector,
  currentWork,
  withMediaWork,
} from '../../__tests__/fixtures/media-fixtures.js';
import { executeVideoTool } from '../director-work-port.js';
import type { WorkbenchHostController } from '../workbench-controller.js';

async function setStyle(host: WorkbenchHostController, fields: object) {
  const output = await callDirector(host, 'edit_timeline', {
    ops: [{ op: 'set_style', ...fields }],
  });
  return VideoToolSchemas.edit_timeline.output.options[0].parse(output).card;
}

const protectedTitle =
  '作品标题是用户自己起的，保留不改。用户明确要求改名时，带上 titleByUser: true 重试。';

it('逐项审批时标题和主题同卡，接受才更新正式作品和最近记录，撤销、重做、重开保持一致', async () => {
  await withMediaWork(async (host, _, root) => {
    const directory = join(root, 'original');
    const initial = { title: '视频', titleSource: 'prompt' };
    await host.dispatch({ type: 'create_work', directory, ...initial });
    await expect(callDirector(host, 'inspect_work', {})).resolves.toMatchObject({
      outline: initial,
    });
    const before = currentWork(host);
    const recent = host.getSnapshot().recentWorks;
    const write = vi.spyOn(host['ctx'], 'writeConfig');
    const renamed = { title: '山里的一天', titleSource: 'director' };
    const visualTheme = { accent: '#cc5511' };
    const card = await setStyle(host, { title: '  山里的一天  ', visualTheme });
    expect(card.status).toBe('pending');
    expect(card.commands).toMatchObject([
      { type: 'set_work_title', ...renamed },
      { type: 'set_visual_theme', visualTheme },
    ]);
    expect(currentWork(host)).toEqual(before);
    await host.dispatch({ type: 'review_card', action: 'preview', cardId: card.cardId });
    expect(host.getSnapshot().recentWorks).toEqual(recent);
    await expect(callDirector(host, 'inspect_work', {})).resolves.toMatchObject({
      outline: initial,
    });
    await host.dispatch({ type: 'review_card', action: 'end_preview', cardId: card.cardId });
    expect(write).not.toHaveBeenCalled();
    await host.dispatch(acceptCardRequest(host, card.cardId));
    expect(currentWork(host)).toMatchObject({ metadata: renamed, visualTheme });
    expect(write).toHaveBeenCalledOnce();
    const updated = recent.map((item) =>
      item.path === directory ? { ...item, title: renamed.title } : item,
    );
    expect(host.getSnapshot().recentWorks).toEqual(updated);
    expect(host['ctx'].config.read().recentWorks).toEqual(updated);
    await expect(callDirector(host, 'inspect_work', {})).resolves.toMatchObject({
      outline: renamed,
    });
    await host.dispatch({ type: 'undo' });
    expect(currentWork(host)).toEqual(before);
    expect(host.getSnapshot().recentWorks).toEqual(recent);
    await host.dispatch({ type: 'redo' });
    expect(host.getSnapshot().recentWorks).toEqual(updated);
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    expect(currentWork(host)).toMatchObject({ metadata: renamed, visualTheme });
  });
});

it('最近列表暂时写入失败不影响已经接受的改名，下一次编辑时补同步', async () => {
  await withMediaWork(async (host) => {
    const { config } = host['ctx'];
    const card = await setStyle(host, { title: '春分', titleByUser: true });
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      vi.spyOn(config, 'write').mockImplementationOnce(() => {
        throw Error('模拟偏好写入失败');
      });
      await host.dispatch(acceptCardRequest(host, card.cardId));
      expect(warning).toHaveBeenCalledWith('最近作品标题更新失败');
      expect(currentWork(host).metadata.title).toBe('春分');
      expect(config.read().recentWorks[0]?.title).not.toBe('春分');
      await setStyle(host, { aspectRatio: '9:16' });
      expect(config.read().recentWorks[0]?.title).toBe('春分');
    } finally {
      warning.mockRestore();
    }
  });
});

it('用户标题和旧作品默认受保护，明确改名后按卡撤销能恢复缺省字段并保留之后的独立编辑', async () => {
  await withMediaWork(async (host, _, root) => {
    const original = currentWork(host).metadata;
    expect(original).not.toHaveProperty('titleSource');
    await expect(callDirector(host, 'inspect_work', {})).resolves.toMatchObject({
      outline: { title: original.title, titleSource: 'user' },
    });
    await expect(setStyle(host, { title: '猜测' })).rejects.toThrow(protectedTitle);
    const card = await setStyle(host, { title: '明确改名', titleByUser: true });
    await host.dispatch(acceptCardRequest(host, card.cardId));
    expect(currentWork(host).metadata).toMatchObject({ title: '明确改名', titleSource: 'user' });
    const aspect = await setStyle(host, { aspectRatio: '9:16' });
    await host.dispatch(acceptCardRequest(host, aspect.cardId));
    await host.dispatch({ type: 'review_card', action: 'undo', cardId: card.cardId });
    expect(currentWork(host).metadata).toStrictEqual(original);
    expect(currentWork(host).aspectRatio).toBe('9:16');
    expect(host.getSnapshot().recentWorks[0]?.title).toBe(original.title);

    const directory = join(root, 'named');
    await host.dispatch({ type: 'create_work', directory, title: '手填', titleSource: 'user' });
    await expect(setStyle(host, { title: '猜测', titleByUser: false })).rejects.toThrow(
      protectedTitle,
    );
    await expect(setStyle(host, { title: '手填', titleByUser: true })).rejects.toThrow(
      '标题与当前相同，无需修改。',
    );
    expect(host.getSnapshot().undoCount).toBe(0);
  });
});

it('同名只改来源不写最近记录，导演可再命名，用户确认命名后不能自动覆盖', async () => {
  await withMediaWork(async (host, _, root) => {
    const directory = join(root, 'prompt');
    await host.dispatch({ type: 'create_work', directory, title: '海风', titleSource: 'prompt' });
    await host.dispatch({ type: 'set_agent_permission_mode', mode: 'auto_accept_edits' });
    const write = vi.spyOn(host['ctx'], 'writeConfig');
    const first = await setStyle(host, { title: '海风' });
    expect(first).toMatchObject({ status: 'accepted', autoAccepted: true });
    expect(currentWork(host).metadata.titleSource).toBe('director');
    await expect(setStyle(host, { title: '海风' })).rejects.toThrow('标题与当前相同，无需修改。');
    expect((await setStyle(host, { title: '海风', aspectRatio: '9:16' })).commands).toEqual([
      { type: 'set_aspect_ratio', aspectRatio: '9:16' },
    ]);
    expect(write).not.toHaveBeenCalled();
    const second = await setStyle(host, { title: '海风入夜' });
    expect(currentWork(host).metadata).toMatchObject({
      title: '海风入夜',
      titleSource: 'director',
    });
    await expect(
      host.dispatch({ type: 'review_card', action: 'undo', cardId: first.cardId }),
    ).rejects.toThrow(second.cardId.slice(0, 8));
    await setStyle(host, { title: '海风入夜', titleByUser: true });
    expect(currentWork(host).metadata.titleSource).toBe('user');
    await expect(setStyle(host, { title: '覆盖' })).rejects.toThrow(protectedTitle);
    expect(write).toHaveBeenCalledOnce();
  });
});

it('驻留作品改名只改原位置的标题，用户从最近作品移除后不会再加回来', async () => {
  await withMediaWork(async (host, directory, root) => {
    await host.dispatch({ type: 'set_agent_permission_mode', mode: 'auto_accept_edits' });
    const work = host['current'];
    if (!work) throw Error('缺少作品');
    const { log } = work.editor;
    const conversationId = log.createConversation();
    log.setConversationPrompting(conversationId, true);
    await host.dispatch({ type: 'create_work', directory: join(root, 'other'), title: '前景' });
    const rename = (title: string) =>
      executeVideoTool(host['ctx'], work, {
        name: 'edit_timeline',
        input: { ops: [{ op: 'set_style', title, titleByUser: true }] },
        signal: new AbortController().signal,
        conversationId,
      });
    const [front, back] = host.getSnapshot().recentWorks;
    expect(back?.path).toBe(directory);
    await rename('后台改名');
    expect(host.getSnapshot().recentWorks).toEqual([front, { ...back, title: '后台改名' }]);
    expect(host.getSnapshot().backgroundWorks[0]?.title).toBe('后台改名');
    await host.dispatch({ type: 'remove_recent_work', path: directory });
    const write = vi.spyOn(host['ctx'], 'writeConfig');
    await rename('再次改名');
    expect(work.title).toBe('再次改名');
    expect(host.getSnapshot().recentWorks).toEqual([front]);
    expect(write).not.toHaveBeenCalled();
    log.setConversationPrompting(conversationId, false);
  });
});

it('以课节入口打开后，即使用户明确要求也不能经导演改课节标题', async () => {
  await withMediaWork(async (host, _, root) => {
    await host.dispatch({ type: 'create_course', directory: join(root, 'course'), title: '摄影' });
    await host.dispatch({ type: 'create_course_episode', title: '第一课' });
    const episode = host.getSnapshot().course?.episodes[0];
    if (!episode) throw Error('缺少课节');
    await host.dispatch({ type: 'open_course_episode', episodeId: episode.episodeId });
    for (const fields of [{}, { titleByUser: true }])
      await expect(setStyle(host, { title: '改名', ...fields })).rejects.toThrow(
        '课节标题由系列课程统一管理，这里不能改。',
      );
    expect(currentWork(host).metadata.title).toBe('第一课');
  });
});

function setLibrary(host: WorkbenchHostController, library: string) {
  mkdirSync(library, { recursive: true });
  host['ctx'].writeConfig({ ...host['ctx'].preferences, projectsDirectory: library });
}

it('空白作品在默认库中定名后关闭自动重命名目录，重名顺延并同步最近作品，重开内容完整', async () => {
  await withMediaWork(async (host, _, root) => {
    const library = join(root, 'library');
    setLibrary(host, library);
    await host.dispatch({ type: 'set_agent_permission_mode', mode: 'auto_accept_edits' });

    await host.dispatch({
      type: 'create_work',
      title: UNTITLED_WORK_TITLE,
      titleSource: 'prompt',
      useDefaultLibrary: true,
    });
    const placeholderDir = join(library, UNTITLED_WORK_TITLE);
    expect(existsSync(placeholderDir)).toBe(true);

    await setStyle(host, { title: '天台决胜局' });
    expect(currentWork(host).metadata.title).toBe('天台决胜局');

    // 预先制造同名目录，验证顺延编号不覆盖已有目录。
    const occupiedDir = join(library, '天台决胜局');
    mkdirSync(occupiedDir, { recursive: true });

    await host.dispatch({ type: 'close_work' });
    const renamedDir = join(library, '天台决胜局-2');
    expect(existsSync(placeholderDir)).toBe(false);
    expect(existsSync(renamedDir)).toBe(true);
    expect(host.getSnapshot().recentWorks[0]).toMatchObject({
      path: renamedDir,
      title: '天台决胜局',
    });

    await host.dispatch({ type: 'open_work', directory: renamedDir });
    expect(currentWork(host).metadata.title).toBe('天台决胜局');
  });
});

it('默认库内未动过的空白占位目录关闭时自动清理；含手动文件或位于库外时保留不动', async () => {
  await withMediaWork(async (host, _, root) => {
    const library = join(root, 'library');
    setLibrary(host, library);

    // 1. 全空占位作品关闭后自动删除目录并移出最近作品
    await host.dispatch({
      type: 'create_work',
      title: UNTITLED_WORK_TITLE,
      titleSource: 'prompt',
      useDefaultLibrary: true,
    });
    const emptyDir = join(library, UNTITLED_WORK_TITLE);
    expect(existsSync(emptyDir)).toBe(true);
    await host.dispatch({ type: 'close_work' });
    expect(existsSync(emptyDir)).toBe(false);
    expect(host.getSnapshot().recentWorks.some((r) => r.path === emptyDir)).toBe(false);

    // 2. 手动放了文件到占位目录时保守保留，绝不误删
    await host.dispatch({
      type: 'create_work',
      title: UNTITLED_WORK_TITLE,
      titleSource: 'prompt',
      useDefaultLibrary: true,
    });
    const withUserFile = join(library, UNTITLED_WORK_TITLE);
    writeFileSync(join(withUserFile, 'notes.txt'), 'keep me');
    await host.dispatch({ type: 'close_work' });
    expect(existsSync(withUserFile)).toBe(true);

    // 3. 用户在库外手动指定的同名目录绝不自动重命名或删除
    const customDir = join(root, UNTITLED_WORK_TITLE);
    await host.dispatch({
      type: 'create_work',
      directory: customDir,
      title: UNTITLED_WORK_TITLE,
      titleSource: 'prompt',
    });
    await host.dispatch({ type: 'close_work' });
    expect(existsSync(customDir)).toBe(true);
  });
});

it('空白作品收到首条消息时自动派生临时标题且保留 prompt 来源，关闭后按派生名整理目录', async () => {
  await withMediaWork(async (host, _, root) => {
    const library = join(root, 'library');
    setLibrary(host, library);
    await host.dispatch({
      type: 'create_work',
      title: UNTITLED_WORK_TITLE,
      titleSource: 'prompt',
      useDefaultLibrary: true,
    });
    const placeholderDir = join(library, UNTITLED_WORK_TITLE);

    // 模拟已启动对话，以 queue_prompt 触发首条消息标题派生而不依赖外部 ACP 进程。
    const work = host['current'];
    if (!work) throw Error('缺少当前作品');
    const conversationId = work.editor.log.createConversation();
    work.editor.log.setConversationPrompting(conversationId, true);
    await host.dispatch({
      type: 'queue_prompt',
      text: '[成片风格] {"label":"口播干货"}\n\n帮我做一条咖啡冲煮指南',
    });
    work.editor.log.setConversationPrompting(conversationId, false);

    expect(currentWork(host).metadata).toMatchObject({
      title: '咖啡冲煮指南',
      titleSource: 'prompt',
    });
    expect(host.getSnapshot().undoCount).toBe(0);
    expect(host.getSnapshot().recentWorks[0]?.title).toBe('咖啡冲煮指南');

    await host.dispatch({ type: 'close_work' });
    expect(existsSync(placeholderDir)).toBe(false);
    expect(existsSync(join(library, '咖啡冲煮指南'))).toBe(true);
  });
});
