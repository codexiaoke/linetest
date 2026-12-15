import type { AppUpdateState, ChatItem, JobRecord, WorkbenchSnapshot } from '@linetest/contracts';
import { expect, it, vi } from 'vitest';
import { fixture } from '../../../renderer/shared/testing/fixture.js';
import { NotificationManager, type DesktopNotification } from '../notification-manager.js';

const opened = fixture('base');
const base: WorkbenchSnapshot = {
  ...opened,
  session: {
    ...opened.session,
    connection: { status: 'ready', sessionId: 'fixture-session' },
    messages: [],
  },
};
const outputPath = '/synthetic/exports/教程.mp4';
const running = {
  kind: 'export',
  id: 'export-1',
  title: '导出',
  state: { status: 'running', progress: 0.5 },
} satisfies JobRecord;
const done: JobRecord = { ...running, state: { status: 'completed', outputPath } };
const pending = {
  kind: 'permission',
  requestId: 'permission-1',
  description: '读取应用配置',
  options: [{ id: 'allow', label: '允许' }],
  response: { status: 'pending' },
} satisfies ChatItem;
const pendingEdit = {
  kind: 'modification',
  card: {
    cardId: 'edit-1',
    summary: '调整片段',
    commands: [{ type: 'move_clip', clipId: 'intro', trackId: 'main', startTick: 0 }],
    tunableParams: [],
    stagingScenePaths: [],
    status: 'pending',
  },
} satisfies ChatItem;

function available(latestVersion: string): AppUpdateState {
  return {
    status: 'available',
    source: 'github',
    checkedAt: '2026-12-09',
    latestVersion,
    downloadUrl: 'https://example.test/linetest.dmg',
    canAutoInstall: false,
  };
}

function withItems(items: readonly ChatItem[], prompting = false): WorkbenchSnapshot {
  return {
    ...base,
    session: {
      ...base.session,
      prompting,
      messages: [{ id: 'reply-1', role: 'agent', turnId: 'turn-1', items }],
    },
  };
}

function setup({ canOpenFile = true, canOpenWork = false } = {}) {
  const showNotification = vi.fn<(notice: DesktopNotification) => void>();
  const isWindowFocused = vi.fn(() => false);
  const showWindow = vi.fn();
  const onOpenExportedFile = vi.fn();
  const onOpenUpdate = vi.fn();
  const onOpenWork = vi.fn();
  const bounceDock = vi.fn();
  const manager = new NotificationManager({
    showNotification,
    isWindowFocused,
    showWindow,
    ...(canOpenWork ? { onOpenWork } : {}),
    ...(canOpenFile ? { onOpenExportedFile } : {}),
    onOpenUpdate,
    bounceDock,
  });
  return {
    manager,
    notices: () => showNotification.mock.calls.map(([notice]) => notice),
    titles: () => showNotification.mock.calls.map(([notice]) => notice.title),
    isWindowFocused,
    showWindow,
    onOpenExportedFile,
    onOpenWork,
    onOpenUpdate,
    bounceDock,
  };
}

it('首帧吸收历史待审、权限、导出与版本信息', () => {
  const { manager, notices, bounceDock } = setup();
  const history = {
    ...withItems([pending, pendingEdit]),
    jobs: [done],
    updateState: available('0.2.0'),
  };
  manager.update(history);
  manager.update(history);
  expect(notices()).toEqual([]);
  expect(bounceDock).not.toHaveBeenCalled();
});

it('后台新增权限或待审卡提醒，单个回合分批生成多张卡也只提醒一次', () => {
  const { manager, titles, notices, showWindow, bounceDock } = setup();
  manager.update({ ...base, session: { ...base.session, prompting: true } });
  manager.update(withItems([pending], true));
  manager.update(withItems([pending, pendingEdit], true));
  const reviewed = { ...pendingEdit, card: { ...pendingEdit.card, status: 'accepted' } } as const;
  manager.update(withItems([pending, reviewed], true));
  const secondCard = { ...pendingEdit, card: { ...pendingEdit.card, cardId: 'edit-2' } };
  manager.update(withItems([pending, reviewed, secondCard], true));
  manager.update(withItems([pending, reviewed, secondCard]));
  expect(titles()).toEqual([
    'AI 导演需要确认操作',
    'AI 导演已生成修改方案，待审阅',
    'AI 导演已完成本轮制作',
  ]);
  for (const notice of notices()) notice.onClick();
  expect(showWindow).toHaveBeenCalledTimes(3);
  expect(bounceDock).toHaveBeenCalledTimes(3);
});

it('回合结束与权限请求同帧到达时优先通知权限', () => {
  const { manager, titles } = setup();
  manager.update(withItems([], true));
  manager.update(withItems([pending]));
  expect(titles()).toEqual(['AI 导演需要确认操作']);
});

it('同一回合的多条权限请求合并，权限处理后同回合再请求也保持去重', () => {
  const { manager, titles } = setup();
  manager.update(base);
  manager.update(withItems([pending, { ...pending, requestId: 'permission-2' }], true));
  manager.update(withItems([], true));
  manager.update(withItems([{ ...pending, requestId: 'permission-3' }], true));
  manager.update(withItems([], true));
  manager.update(withItems([]));
  const next = withItems([{ ...pending, requestId: 'permission-4' }], true);
  manager.update({
    ...next,
    session: {
      ...next.session,
      messages: [
        ...withItems([]).session.messages,
        ...next.session.messages.map((message) => ({
          ...message,
          id: 'reply-2',
          turnId: 'turn-2',
        })),
      ],
    },
  });
  expect(titles()).toEqual(['AI 导演需要确认操作', 'AI 导演已完成本轮制作', 'AI 导演需要确认操作']);
});

it.each(['connection', 'disconnected', 'failed', 'interrupted', 'system'] as const)(
  '本轮失败或停止由 %s 标记时不发完成通知，下一轮正常完成仍提醒',
  (reason) => {
    const { manager, titles } = setup();
    manager.update(base);
    manager.update({ ...base, session: { ...base.session, prompting: true } });
    const last = {
      id: 'last',
      role: reason === 'system' ? 'system' : 'agent',
      turnId: 'turn-1',
      items: [{ kind: 'text', text: reason === 'system' ? '已停止本轮生成。' : '回复' }],
      ...(reason === 'failed' || reason === 'interrupted' ? { status: reason } : {}),
    } satisfies WorkbenchSnapshot['session']['messages'][number];
    const finished: WorkbenchSnapshot = {
      ...base,
      session: {
        ...base.session,
        messages: [last],
        connection:
          reason === 'connection'
            ? { status: 'failed', message: '握手失败' }
            : reason === 'disconnected'
              ? { status: 'disconnected' }
              : base.session.connection,
      },
    };
    manager.update(finished);
    expect(titles()).toEqual([]);

    manager.update({ ...finished, session: { ...finished.session, prompting: true } });
    manager.update({
      ...finished,
      session: {
        ...finished.session,
        connection: { status: 'ready', sessionId: 'session' },
        messages: [
          last,
          { ...last, id: 'fresh', role: 'agent', status: 'completed', turnId: 'turn-2' },
        ],
      },
    });
    expect(titles()).toEqual(['AI 导演已完成本轮制作']);
  },
);

it('清理无待审卡的历史回合去重记录', () => {
  const { manager, titles } = setup();
  manager.update(base);
  manager.update(withItems([pendingEdit]));
  manager.update(
    withItems([{ ...pendingEdit, card: { ...pendingEdit.card, status: 'accepted' } }]),
  );
  manager.update(withItems([{ ...pendingEdit, card: { ...pendingEdit.card, cardId: 'later' } }]));
  expect(titles()).toEqual(['AI 导演已生成修改方案，待审阅', 'AI 导演已生成修改方案，待审阅']);
});

it('后台仅通知从进行中或排队进入成功或失败的导出，打开正确的文件', () => {
  const { manager, notices, titles, showWindow, onOpenExportedFile } = setup();
  const queued = { ...running, id: 'queued', state: { status: 'queued' } } as const;
  const cancelled = { ...running, id: 'cancelled' };
  const ingest = { ...running, kind: 'ingest', id: 'ingest' } as const;
  const failedMessage = '找不到编码器\n' + '详情'.repeat(100);
  const finished: WorkbenchSnapshot = {
    ...base,
    jobs: [
      done,
      { ...queued, state: { status: 'failed', message: failedMessage } },
      { ...cancelled, state: { status: 'cancelled' } },
      { ...ingest, state: { status: 'completed' } },
      { ...done, id: 'historic' },
    ],
  };
  manager.update({ ...base, jobs: [running, queued, cancelled, ingest] });
  manager.update(finished);
  manager.update(finished);
  expect(titles()).toEqual(['成片导出完成', '成片导出失败']);
  const [success, failure] = notices();
  expect(success?.body).toBe('教程.mp4');
  expect(failure?.body).toMatch(/^找不到编码器 .*…$/);
  expect(failure?.body).toHaveLength(160);
  success?.onClick();
  failure?.onClick();
  expect(onOpenExportedFile).toHaveBeenCalledExactlyOnceWith(outputPath);
  expect(showWindow).toHaveBeenCalledOnce();
});

it.each([false, true])('缺少可打开的成片路径或打开端口时聚焦主窗（路径存在 %s）', (hasPath) => {
  const { manager, notices, showWindow } = setup({ canOpenFile: !hasPath });
  manager.update({ ...base, jobs: [running] });
  manager.update({ ...base, jobs: [hasPath ? done : { ...done, state: { status: 'completed' } }] });
  notices()[0]?.onClick();
  expect(showWindow).toHaveBeenCalledOnce();
});

it('前台更新所有基线，失焦后没有旧事件补发', () => {
  const { manager, isWindowFocused, notices, bounceDock } = setup();
  manager.update({ ...withItems([], true), jobs: [running] });
  const finished = {
    ...withItems([pending, pendingEdit]),
    jobs: [done],
    updateState: available('0.2.0'),
  };
  isWindowFocused.mockReturnValue(true);
  manager.update(finished);
  isWindowFocused.mockReturnValue(false);
  manager.update(finished);
  expect(notices()).toEqual([]);
  expect(bounceDock).not.toHaveBeenCalled();
});

it.each([
  ['enabled', []],
  ['onDirectorEvent', ['成片导出完成', '发现 Linetest 新版本 v0.2.0']],
  ['onExportDone', ['AI 导演已完成本轮制作', '发现 Linetest 新版本 v0.2.0']],
  ['onUpdateAvailable', ['AI 导演已完成本轮制作', '成片导出完成']],
] as const)('%s 关闭期间只提醒仍启用的分类，重新开启不补发', (flag, expected) => {
  const { manager, titles } = setup();
  manager.update({ ...withItems([], true), jobs: [running] });
  const snapshot = { ...base, jobs: [done], updateState: available('0.2.0') };
  manager.update({
    ...snapshot,
    desktopPrefs: {
      ...snapshot.desktopPrefs,
      notifications: { ...snapshot.desktopPrefs.notifications, [flag]: false },
    },
  });
  manager.update(snapshot);
  expect(titles()).toEqual(expected);
});

it('更新通知按版本跨检查和重置去重，新版本仍可点击进入更新', () => {
  const { manager, titles, notices, onOpenUpdate } = setup();
  manager.update(base);
  manager.update({ ...base, updateState: available('0.2.0') });
  manager.update({ ...base, updateState: available('v0.2.0') });
  manager.reset();
  manager.update(base);
  manager.update({ ...base, updateState: available('v0.2.0') });
  manager.update({ ...base, updateState: available('0.3.0-beta.1') });
  expect(titles()).toEqual(['发现 Linetest 新版本 v0.2.0', '发现 Linetest 新版本 v0.3.0-beta.1']);
  notices()[1]?.onClick();
  expect(onOpenUpdate).toHaveBeenCalledOnce();
});

it('最多保留最近 50 条更新通知去重记录', () => {
  const { manager, titles } = setup();
  manager.update(base);
  for (let minor = 1; minor <= 51; minor++) {
    manager.update({ ...base, updateState: available(`0.${minor}.0`) });
  }
  manager.update({ ...base, updateState: available('0.2.0') });
  expect(titles()).toHaveLength(51);
  manager.update({ ...base, updateState: available('0.1.0') });
  expect(titles()).toHaveLength(52);
  expect(titles().at(-1)).toBe('发现 Linetest 新版本 v0.1.0');
});

it('切换作品或对话时吸收历史卡，切换对话期间的真实导出完成仍提醒', () => {
  const { manager, titles } = setup();
  manager.update({ ...withItems([], true), jobs: [running] });
  const copiedWork = { ...withItems([pending, pendingEdit]), jobs: [done] };
  if (copiedWork.view.status === 'empty') throw new Error('缺少作品测试数据');
  // 同一作品 ID 的磁盘副本也有各自的任务和待审记录。
  const nextWork = {
    ...copiedWork,
    view: { ...copiedWork.view, workDirectory: '/synthetic/copy' },
  };
  manager.update(nextWork);
  manager.update({ ...nextWork, jobs: [running] });
  manager.update({
    ...nextWork,
    session: {
      ...nextWork.session,
      activeConversationId: 'other-chat',
      messages: [
        {
          id: 'older-reply',
          role: 'agent',
          items: [
            { ...pending, requestId: 'old-permission' },
            { ...pendingEdit, card: { ...pendingEdit.card, cardId: 'old-edit' } },
          ],
        },
      ],
    },
  });
  expect(titles()).toEqual(['成片导出完成']);
  manager.dispose();
  manager.dispose();
  manager.update({ ...nextWork, updateState: available('0.2.0') });
  expect(titles()).toEqual(['成片导出完成']);
});

function foreground(workDirectory: string, snapshot = base): WorkbenchSnapshot {
  if (snapshot.view.status === 'empty') throw new Error('缺少作品测试数据');
  return { ...snapshot, view: { ...snapshot.view, workDirectory } };
}

function background(title: string, status: WorkbenchSnapshot['backgroundWorks'][number]['status']) {
  if (base.view.status === 'empty') throw new Error('缺少作品测试数据');
  return {
    title,
    workId: base.view.work.metadata.id,
    workDirectory: '/synthetic/' + title,
    status,
    pendingCardCount: 0,
    updatedAt: '2026-12-15',
  };
}

it('切回相同作品保留回合和导出记录，不重复提醒同一回合的待办', () => {
  const { manager, titles } = setup();
  manager.update(foreground('/A', { ...withItems([], true), jobs: [running] }));
  manager.update(foreground('/B', { ...withItems([pending]), jobs: [done] }));
  const returned = foreground('/A', { ...withItems([pending], true), jobs: [done] });
  manager.update(returned);
  manager.update(foreground('/B'));
  manager.update(returned);
  expect(titles()).toEqual(['AI 导演需要确认操作', '成片导出完成']);
});

it('聚焦时按目录通知多个后台作品，仅响应从运行中离开的边沿，点击打开对应作品', () => {
  const { manager, isWindowFocused, notices, titles, onOpenWork, showWindow } = setup({
    canOpenWork: true,
  });
  isWindowFocused.mockReturnValue(true);
  const view = foreground('/synthetic/当前');
  manager.update({ ...view, backgroundWorks: [background('甲', 'completed')] });
  manager.update({
    ...view,
    backgroundWorks: [
      background('甲', 'running'),
      background('乙', 'running'),
      background('丙', 'running'),
    ],
  });
  const stopped = {
    ...view,
    backgroundWorks: [
      background('乙', 'waiting_user'),
      background('甲', 'completed'),
      background('丙', 'failed'),
      background('丁', 'completed'),
    ],
  };
  manager.update(stopped);
  manager.update(stopped);
  manager.update({ ...view, backgroundWorks: [background('乙', 'completed')] });
  expect(titles()).toEqual(['「乙」需要确认操作', '「甲」后台制作已完成', '「丙」后台运行失败']);
  for (const notice of notices()) notice.onClick();
  expect(onOpenWork.mock.calls).toEqual([['/synthetic/乙'], ['/synthetic/甲'], ['/synthetic/丙']]);
  expect(showWindow).not.toHaveBeenCalled();
});

it('同一作品进入前景时只发前景通知，后台完成后切回也不补发同一回合', () => {
  const { manager, titles, notices, showWindow } = setup();
  const a = foreground('/synthetic/甲');
  const b = foreground('/synthetic/乙');
  const busy = foreground('/synthetic/甲', withItems([], true));
  manager.update(busy);
  manager.update({ ...b, backgroundWorks: [background('甲', 'running')] });
  manager.update({ ...a, backgroundWorks: [background('甲', 'completed')] });
  expect(titles()).toEqual(['AI 导演已完成本轮制作']);
  manager.update(busy);
  manager.update({ ...b, backgroundWorks: [background('甲', 'running')] });
  manager.update({ ...b, backgroundWorks: [background('甲', 'completed')] });
  manager.update(a);
  expect(titles()).toEqual(['AI 导演已完成本轮制作', '「甲」后台制作已完成']);
  notices()[1]?.onClick();
  expect(showWindow).toHaveBeenCalledOnce();
});

it.each(['enabled', 'onDirectorEvent'] as const)('%s 关闭及重置期间的后台事件不会补发', (flag) => {
  const { manager, titles } = setup();
  const busy = { ...base, backgroundWorks: [background('甲', 'running')] };
  const ended = { ...base, backgroundWorks: [background('甲', 'failed')] };
  manager.update(busy);
  manager.update({
    ...ended,
    desktopPrefs: {
      ...base.desktopPrefs,
      notifications: { ...base.desktopPrefs.notifications, [flag]: false },
    },
  });
  manager.update(ended);
  manager.update(busy);
  manager.reset();
  manager.update(ended);
  expect(titles()).toEqual([]);
  manager.update(busy);
  manager.update(ended);
  expect(titles()).toEqual(['「甲」后台运行失败']);
});
