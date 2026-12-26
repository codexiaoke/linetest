import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { AssistantThread } from '../collaboration/AssistantThread';
import { SubagentsPanel } from '../collaboration/SubagentsPanel';
import {
  formatCompactPreview,
  groupThreads,
  withAssistants,
  type AssistantThreads,
  type Turn,
} from '../collaboration/threads';
import { buildMentionOptions, detectCommandTrigger } from '../composer/composer-skills';
import { emptyDirector, noopSend, renderDirector } from './agent-panel-harness';

it('输入框已移除 @ 按钮与模型截胡，@ 仅在空白边界引用作品素材/片段', () => {
  const html = renderDirector(emptyDirector());
  expect(html).not.toContain('点名模型');
  expect(html).not.toContain('启动智能体');
  expect(detectCommandTrigger('让@de', 4)).toBeNull();
  expect(detectCommandTrigger('参考 @片头', 6)).toMatchObject({
    mode: 'mention',
    symbol: '@',
    query: '片头',
  });
  const mentions = buildMentionOptions(emptyDirector().view, 'deepseek');
  expect(mentions.every((m) => ['clip', 'asset', 'annotation'].includes(m.kind))).toBe(true);
});

it('主对话对齐 T3 Code：内联子智能体行含预览、状态与悬停卡，顶栏展示子智能体计数', () => {
  const snapshot = emptyDirector();
  const baseTask: Turn = {
    id: 'sub-1',
    threadId: 'sub-1',
    title: '评价当前作品',
    origin: 'delegated',
    target: 'builtin:ds/chat',
    agentId: 'builtin',
    label: 'DeepSeek / DeepSeek V4.1 Flash',
    task: '检查时间轴与节奏并给出评价',
    anchor: null,
    status: 'running',
    progress: '正在查看作品概况',
    result: '',
  };
  const runningHtml = renderDirector({
    ...snapshot,
    session: { ...snapshot.session, assistantTasks: [baseTask] },
  });
  expect(runningHtml).toContain('评价当前作品');
  expect(runningHtml).toContain('正在查看作品概况');
  expect(runningHtml).toContain('停止子智能体');
  expect(runningHtml).toContain('子智能体（1）');
  expect(runningHtml).not.toContain('带回导演');

  const doneHtml = renderDirector({
    ...snapshot,
    session: {
      ...snapshot.session,
      assistantTasks: [
        {
          ...baseTask,
          status: 'completed',
          result: '**整体节奏紧凑**，建议把第 12 秒过渡加快。',
        },
      ],
    },
  });
  expect(doneHtml).toContain('整体节奏紧凑，建议把第 12 秒过渡加快。');
  expect(doneHtml).not.toContain('停止子智能体');
  expect(formatCompactPreview('**结论**：[查看](https://example.com) `ok`')).toBe('结论：查看 ok');
});

it('子智能体详情侧栏展示独立工作日志与自动回传状态，无手动带回导演按钮，总览面板汇总全部子任务', () => {
  const first: Turn = {
    id: 'a',
    threadId: 'a',
    title: '审校全片节奏',
    origin: 'delegated',
    target: 'acp:codex',
    agentId: 'codex',
    status: 'completed',
    task: '请检查全片节奏与字幕排版',
    result: '**开场有力**，第 42 秒略长。',
    label: 'Codex',
    anchor: null,
    startedAt: 1000,
    finishedAt: 5000,
    items: [
      { kind: 'thought', text: '先检查大纲与片段时长' },
      {
        kind: 'tool_call',
        toolCallId: 'tc-1',
        title: 'inspect_work',
        name: 'inspect_work',
        status: 'completed',
      },
    ],
  };
  const second: Turn = {
    ...first,
    id: 'b',
    origin: 'user',
    task: '第 42 秒怎么改更好？',
    result: '把停顿缩短 1.5 秒。',
    items: undefined,
  };
  const other: Turn = {
    id: 'c',
    threadId: 'c',
    title: '文案润色',
    origin: 'delegated',
    target: 'builtin:ds/chat',
    agentId: 'builtin',
    status: 'running',
    task: '润色开场旁白',
    progress: '正在思考…',
    result: '',
    label: 'DeepSeek / Chat',
    anchor: null,
  };
  const threads = groupThreads([first, second, other]);
  const rows = withAssistants([], [], threads);
  expect(rows.map((r) => r.id)).toEqual(['a', 'c']);

  const threadA = threads.get('a');
  if (!threadA) throw Error('missing thread');
  const detailHtml = renderToStaticMarkup(
    createElement(AssistantThread, {
      thread: threadA,
      totalThreads: threads.size,
      snapshot: emptyDirector(),
      send: noopSend,
      backToOverview: () => {},
      close: () => {},
      stop: () => {},
      onOpenLink: () => {},
    }),
  );
  expect(detailHtml).toContain('主导演委派');
  expect(detailHtml).toContain('工作了 4 秒');
  expect(detailHtml).toContain('<strong>开场有力</strong>');
  expect(detailHtml).toContain('已自动回传主导演');
  expect(detailHtml).toContain('把停顿缩短 1.5 秒。');
  expect(detailHtml).not.toContain('带回导演');

  const fakeAssistants: AssistantThreads = {
    threads,
    runningCount: 1,
    opened: undefined,
    overviewOpen: true,
    panelOpen: true,
    select: () => {},
    selectByTaskId: () => {},
    toggleOverview: () => {},
    backToOverview: () => {},
    close: () => {},
    stop: () => {},
  };
  const overviewHtml = renderToStaticMarkup(
    createElement(SubagentsPanel, { assistants: fakeAssistants }),
  );
  expect(overviewHtml).toContain('审校全片节奏');
  expect(overviewHtml).toContain('文案润色');
  expect(overviewHtml).toContain('1 运行中 · 1 已完成 · 共 2 个子智能体');
});

it('异步子智能体完成唤醒消息渲染为安静的生命周期行，不渲染为用户气泡', () => {
  const base = emptyDirector();
  const html = renderDirector({
    ...base,
    session: {
      ...base.session,
      messages: [
        {
          id: 'wake-1',
          role: 'user',
          items: [{ kind: 'text', text: '【子智能体委派结果回执】很长的内部系统文本' }],
          subagentWake: { taskIds: ['sub-1'], summary: '评价当前作品 · 已完成' },
          createdAt: '2026-12-26T01:00:00.000Z',
          turnId: 'turn-2',
        },
      ],
    },
  });
  expect(html).toContain('评价当前作品 · 已完成');
  expect(html).not.toContain('【子智能体委派结果回执】');
  expect(html).not.toContain('编辑重发');
});

it('对齐 T3 Code 启动与完成状态：回合内子智能体在启动/运行中与失败时显示在正文上方，完成后收进工作日志折叠区', () => {
  const base = emptyDirector();
  const userMsg = {
    id: 'u-1',
    role: 'user' as const,
    items: [{ kind: 'text' as const, text: '让子智能体查一下标题' }],
    createdAt: '2026-12-26T10:00:00.000Z',
    turnId: 'turn-1',
  };
  const agentBase = {
    id: 'a-1',
    role: 'agent' as const,
    createdAt: '2026-12-26T10:00:01.000Z',
    turnId: 'turn-1',
  };
  const taskBase: Turn = {
    id: 'sub-1',
    threadId: 'sub-1',
    parentTurnId: 'turn-1',
    title: '读取作品标题和画幅',
    origin: 'delegated',
    target: 'acp:antigravity',
    agentId: 'antigravity',
    label: 'Antigravity / gemini-helium',
    task: '调用 inspect_work 读取标题',
    anchor: 'a-1',
    status: 'running',
    progress: '正在查看作品概况',
    result: '',
    startedAt: 1000,
  };

  // 1. 启动/运行中：展开在工作过程内、不带多余状态圆点
  const launchingHtml = renderDirector({
    ...base,
    session: {
      ...base.session,
      prompting: true,
      messages: [
        userMsg,
        {
          ...agentBase,
          status: 'running',
          items: [
            {
              kind: 'tool_call',
              toolCallId: 'tc-del',
              name: 'delegate_task',
              title: 'MCP Tool delegate_task',
              status: 'in_progress',
            },
          ],
        },
      ],
      assistantTasks: [taskBase],
    },
  });
  expect(launchingHtml).toContain('读取作品标题和画幅');
  expect(launchingHtml).toContain('正在查看作品概况');
  expect(launchingHtml).toContain('停止子智能体');
  expect(launchingHtml).not.toContain('statusDot');

  // 2. 完成后：自动折叠进“工作了 X 秒 >”，绝不挂在最终回答正文下方
  const settledHtml = renderDirector({
    ...base,
    session: {
      ...base.session,
      prompting: false,
      messages: [
        userMsg,
        {
          ...agentBase,
          status: 'completed',
          completedAt: '2026-12-26T10:00:16.000Z',
          items: [
            {
              kind: 'tool_call',
              toolCallId: 'tc-del',
              name: 'delegate_task',
              title: 'MCP Tool delegate_task',
              status: 'completed',
            },
            { kind: 'text', text: '子智能体回报标题为测试作品。' },
          ],
        },
      ],
      assistantTasks: [
        { ...taskBase, status: 'completed', finishedAt: 13000, result: '标题为测试作品' },
      ],
    },
  });
  expect(settledHtml).toContain('工作了 16 秒');
  expect(settledHtml).toContain('子智能体回报标题为测试作品。');
  expect(settledHtml).not.toContain('读取作品标题和画幅');
  expect(settledHtml).toContain('子智能体（1）');

  // 3. 异步运行中（主回合已结束但子智能体仍在后台跑）：折叠头提示运行数，子智能体钉在正文上方
  const asyncHtml = renderDirector({
    ...base,
    session: {
      ...base.session,
      prompting: false,
      messages: [
        userMsg,
        {
          ...agentBase,
          status: 'completed',
          completedAt: '2026-12-26T10:00:05.000Z',
          items: [{ kind: 'text', text: '已派发后台评审，完成后会自动汇总。' }],
        },
      ],
      assistantTasks: [taskBase],
    },
  });
  expect(asyncHtml).toContain('工作了 5 秒 · 1 个子智能体运行中');
  expect(asyncHtml.indexOf('读取作品标题和画幅')).toBeLessThan(
    asyncHtml.indexOf('已派发后台评审，完成后会自动汇总。'),
  );

  // 4. 失败的子智能体：折叠态下仍钉在正文上方可见，不静默隐藏
  const failedHtml = renderDirector({
    ...base,
    session: {
      ...base.session,
      prompting: false,
      messages: [
        userMsg,
        {
          ...agentBase,
          status: 'completed',
          completedAt: '2026-12-26T10:00:08.000Z',
          items: [{ kind: 'text', text: '子智能体未能读取作品。' }],
        },
      ],
      assistantTasks: [{ ...taskBase, status: 'failed', finishedAt: 7000, result: '' }],
    },
  });
  expect(failedHtml.indexOf('读取作品标题和画幅')).toBeLessThan(
    failedHtml.indexOf('子智能体未能读取作品。'),
  );
});
