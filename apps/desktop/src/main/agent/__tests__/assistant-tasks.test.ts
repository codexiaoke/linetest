import { expect, it, vi } from 'vitest';
import { withMediaWork } from '../../__tests__/fixtures/media-fixtures.js';
import { TestWorker, secret, provider, setup } from './director-worker-fixture.js';

function fixture() {
  const workers: TestWorker[] = [];
  const options: NonNullable<Parameters<typeof withMediaWork>[1]> = {
    createBuiltinWorker(state) {
      const worker = new TestWorker(state);
      workers.push(worker);
      return worker;
    },
  };
  async function at(i: number) {
    await vi.waitFor(() => expect(workers[i]?.requests).toHaveLength(1));
    const worker = workers[i];
    const turn = worker?.requests[0];
    if (!worker || !turn) throw Error('缺少智能体请求');
    return { worker, turn };
  }
  return { workers, options, at };
}
it('点名才启动，协作与导演独立运行，结果只进原对话，转录、权限与模型互不影响', async () => {
  const { workers, options, at } = fixture();
  await withMediaWork(async (host) => {
    const work = await setup(host);
    await host.dispatch({
      type: 'save_builtin_provider',
      provider: { ...provider, id: 'writer', name: '编剧' },
    });
    const main = host.dispatch({ type: 'send_prompt', text: '写镜头代码' });
    const director = await at(0);
    expect(workers).toHaveLength(1);
    const convo = director.turn.conversationId;
    const request = {
      type: 'start_assistant',
      workId: work.workId,
      conversationId: convo,
      target: 'builtin:writer/text',
      task: '写剧本',
    } as const;
    const task = host.dispatch(request);
    const child = await at(1);
    expect(child.turn).toMatchObject({
      userMessage: { text: '写剧本' },
      tools: [],
      transcript: [],
    });
    expect(child.turn.conversationId).not.toBe(convo);
    expect(host.getSnapshot().session).toMatchObject({
      prompting: true,
      assistantTasks: [{ label: '编剧 / text', status: 'running' }],
    });
    await expect(host.dispatch(request)).rejects.toThrow('已有协作任务');
    await host.dispatch({ type: 'create_conversation' });
    expect(host.getSnapshot().session.assistantTasks).toBeUndefined();
    child.worker.emit({
      type: 'stream_event',
      event: 'text',
      turnId: child.turn.turnId,
      delta: '第一幕 ' + secret,
    });
    child.worker.finish(child.turn);
    await task;
    expect(host.getSnapshot().session.assistantTasks).toBeUndefined();
    await host.dispatch({ type: 'select_conversation', conversationId: convo });
    const snap = host.getSnapshot().session;
    expect(snap.assistantTasks).toMatchObject([{ status: 'completed', result: '第一幕 [已隐藏]' }]);
    expect(snap.prompting).toBe(true);
    expect(JSON.stringify(snap.messages)).not.toContain('第一幕');
    expect(work.editor.repo.index.getAgentTranscript(convo)).toBeUndefined();
    director.worker.finish(director.turn);
    await main;
    expect(workers).toHaveLength(2);
    await host.dispatch({ type: 'reset_session', clearHistory: true });
    expect(host.getSnapshot().session.assistantTasks).toBeUndefined();
  }, options);
});
it('错目标和未确认的内置服务不消耗额度，停止协作不打断当前导演', async () => {
  const { workers, options, at } = fixture();
  await withMediaWork(async (host) => {
    const work = host['current'];
    if (!work) throw Error('缺少作品');
    const start = {
      type: 'start_assistant',
      workId: work.workId,
      conversationId: work.editor.log.state.activeConversationId,
      target: 'builtin:one/text',
      task: '审稿',
    } as const;
    await expect(host.dispatch(start)).rejects.toThrow('确认使用');
    await setup(host);
    const main = host.dispatch({ type: 'send_prompt', text: '当前导演' });
    const director = await at(0);
    const req = { ...start, conversationId: director.turn.conversationId };
    await expect(host.dispatch({ ...req, workId: 'stale' })).rejects.toThrow('已切换');
    await expect(host.dispatch({ ...req, target: 'builtin:lost/model' })).rejects.toThrow();
    expect(workers).toHaveLength(1);
    const child = host.dispatch(req);
    const { turn } = await at(1);
    const stop = {
      type: 'stop_assistant',
      workId: req.workId,
      conversationId: req.conversationId,
      taskId: turn.turnId,
    } as const;
    await expect(host.dispatch({ ...stop, taskId: 'old' })).rejects.toThrow();
    await host.dispatch(stop);
    await child;
    expect(host.getSnapshot().session).toMatchObject({
      prompting: true,
      assistantTasks: [{ status: 'interrupted' }],
    });
    director.worker.finish(director.turn);
    await main;
  }, options);
});

it('协作能作为首条输入，重开恢复结果并标记中断，删除不遗留任务', async () => {
  const { workers, options, at } = fixture();
  await withMediaWork(async (host, directory) => {
    const work = await setup(host);
    const first = host.dispatch({
      type: 'start_assistant',
      workId: work.workId,
      conversationId: work.editor.log.state.activeConversationId,
      target: 'builtin:one/text',
      task: '写一段开场',
    });
    const { turn, worker } = await at(0);
    worker.emit({ type: 'stream_event', event: 'text', turnId: turn.turnId, delta: '火车进站。' });
    worker.finish(turn);
    await first;
    const { activeConversationId, conversations, messages } = host.getSnapshot().session;
    if (!activeConversationId) throw Error('缺少首条对话');
    expect(conversations?.[0]?.title).toBe('写一段开场');
    expect(messages).toEqual([]);
    work.editor.repo.index.assistants.add(activeConversationId, {
      id: 'unfinished',
      label: '编剧',
      task: '未完成任务',
      anchor: null,
      status: 'running',
      result: '',
    });
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    expect(host.getSnapshot().session.assistantTasks).toMatchObject([
      { status: 'completed', result: '火车进站。' },
      { status: 'interrupted', result: '' },
    ]);
    expect(workers).toHaveLength(1);
    await host.dispatch({ type: 'delete_conversation', conversationId: activeConversationId });
    const history = host['current']?.editor.repo.index.assistants;
    history?.finish('unfinished', 'completed', '迟到回包');
    expect(history?.list(activeConversationId)).toEqual([]);
  }, options);
});

it('点名的模型失败后不重试、不切换到导演，也不把残缺的输出当成完成稿', async () => {
  const { workers, options, at } = fixture();
  await withMediaWork(async (host) => {
    const work = await setup(host);
    const start = host.dispatch({
      type: 'start_assistant',
      workId: work.workId,
      conversationId: work.editor.log.state.activeConversationId,
      target: 'builtin:one/text',
      task: '独立写稿',
    });
    const { turn, worker } = await at(0);
    expect(turn.config.fallbackModelId).toBeUndefined();
    worker.emit({ type: 'stream_event', event: 'text', turnId: turn.turnId, delta: '还没写完' });
    worker.finish(turn, 'error');
    await start;
    expect(host.getSnapshot().session).toMatchObject({
      messages: [],
      prompting: false,
      assistantTasks: [{ status: 'failed', result: '' }],
    });
    expect(workers).toHaveLength(1);
    expect(worker.requests).toHaveLength(1);
    expect(worker.listeners.size).toBe(0);
    expect(work.assistantRuns?.size).toBe(0);
  }, options);
});

it('跨重开只把同一协作的已完成稿交给原模型；其他协作、伪造与过期追问均不串入', async () => {
  const { options, at, workers } = fixture();
  await withMediaWork(async (host, directory) => {
    const work = await setup(host);
    const workId = work.workId;
    const start = (task: string) =>
      host.dispatch({
        type: 'start_assistant',
        workId,
        conversationId: host.getSnapshot().session.activeConversationId,
        target: 'builtin:one/text',
        task,
      });
    const initial = start('练琴开场');
    const a = await at(0);
    const first = a.turn.turnId;
    a.worker.emit({ type: 'stream_event', event: 'text', turnId: first, delta: '第一声琴响' });
    expect(host.getSnapshot().session.assistantTasks?.[0]).toMatchObject({
      status: 'running',
      threadId: first,
      result: '第一声琴响',
    });
    a.worker.finish(a.turn);
    await initial;
    const other = start('其他主题');
    const b = await at(1);
    b.worker.emit({
      type: 'stream_event',
      event: 'text',
      turnId: b.turn.turnId,
      delta: '另一个故事',
    });
    b.worker.finish(b.turn);
    await other;
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    const conversationId = host.getSnapshot().session.activeConversationId;
    if (!conversationId) throw Error('没有对话');
    const next = {
      type: 'continue_assistant',
      workId,
      conversationId,
      previousId: first,
      task: '再短一点',
    } as const;
    await expect(host.dispatch({ ...next, previousId: 'missing' })).rejects.toThrow();
    await expect(host.dispatch({ ...next, conversationId: 'other' })).rejects.toThrow();
    const more = host.dispatch(next);
    const c = await at(2);
    expect(c.turn.userMessage.text).toContain('第一声琴响');
    expect(c.turn.userMessage.text).toContain('再短一点');
    expect(c.turn.userMessage.text).not.toContain('另一个故事');
    expect(c.turn.config).toEqual(a.turn.config);
    c.worker.emit({ type: 'stream_event', event: 'text', turnId: c.turn.turnId, delta: '琴响' });
    c.worker.finish(c.turn);
    await more;
    const last = host.getSnapshot().session.assistantTasks?.at(-1);
    expect(last).toMatchObject({
      threadId: first,
      status: 'completed',
      result: '琴响',
      target: 'builtin:one/text',
    });
    expect(last?.finishedAt).toBeGreaterThanOrEqual(last?.startedAt ?? Infinity);
    await expect(host.dispatch(next)).rejects.toThrow('已有新回复');
    expect(workers).toHaveLength(3);
  }, options);
});

it('一句话明确分工时两边各自只收到自己的任务', async () => {
  const { options, at } = fixture();
  await withMediaWork(async (host) => {
    const work = await setup(host);
    const both = host.dispatch({
      type: 'start_assistant',
      workId: work.workId,
      conversationId: work.editor.log.state.activeConversationId,
      target: 'builtin:one/text',
      task: '写一段独白',
      directorTask: '继续做手部特写',
    });
    const pair = await Promise.all([at(0), at(1)]);
    const child = pair.find((v) => !v.turn.tools.length);
    const main = pair.find((v) => v.turn.tools.length);
    expect(child?.turn.userMessage.text).toBe('写一段独白');
    expect(main?.turn.userMessage.text).toContain('继续做手部特写');
    expect(main?.turn.userMessage.text).not.toContain('写一段独白');
    for (const { worker, turn } of pair) worker.finish(turn);
    await both;
  }, options);
});
