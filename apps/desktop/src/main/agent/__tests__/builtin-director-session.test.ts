import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { BUILTIN_DIRECTOR } from '@linetest/contracts';
import { applyFixture, voiceClip, withMediaWork } from '../../__tests__/fixtures/media-fixtures.js';
import { WorkRepository } from '../../domains/work/index.js';
import { PowerSaveCoordinator } from '../../infra/power-save.js';
import { directorWorkPort } from '../../workbench/director-work-port.js';
import type { WorkbenchHostController } from '../../workbench/workbench-controller.js';
import { TestWorker, secret, usage } from './director-worker-fixture.js';

const provider = {
  id: 'one',
  provider: 'custom',
  name: '工作台',
  baseUrl: 'https://example.invalid/v1',
  apiKey: secret,
  customModels: [{ id: 'text', supportsImages: false, reasoning: false, contextWindow: 32000 }],
};

function fixture() {
  const workers: TestWorker[] = [];
  const adapter = { start: vi.fn(() => 0), stop: vi.fn() };
  const powerSave = new PowerSaveCoordinator(adapter);
  const confirmInterruptWork = vi.fn(async () => 'stay' as const);
  const options: NonNullable<Parameters<typeof withMediaWork>[1]> = {
    powerSave,
    confirmInterruptWork,
    createBuiltinWorker(state) {
      const worker = new TestWorker(state);
      workers.push(worker);
      return worker;
    },
  };
  return { workers, adapter, powerSave, options, confirmInterruptWork };
}

async function setup(host: WorkbenchHostController) {
  await host.dispatch({ type: 'set_preferred_agent', preferredAgent: BUILTIN_DIRECTOR });
  await host.dispatch({ type: 'save_builtin_provider', provider });
  await host.dispatch({ type: 'accept_builtin_disclosure' });
  const work = host['current'];
  if (!work) throw new Error('缺少作品');
  return work;
}

async function start(host: WorkbenchHostController, workers: TestWorker[], text: string) {
  const done = host.dispatch({ type: 'send_prompt', text });
  await vi.waitFor(() => expect(workers.at(-1)?.requests.at(-1)?.userMessage.text).toContain(text));
  const worker = workers.at(-1);
  const turn = worker?.requests.at(-1);
  if (!worker || !turn) throw new Error('回合未启动');
  return { worker, turn, done };
}

async function cards(worker: TestWorker, turnId: string) {
  worker.emit({
    type: 'tool_call',
    turnId,
    callId: 'proposal',
    name: 'edit_timeline',
    args: {
      summary: '原会话修改卡',
      commands: [{ type: 'add_track', track: { id: 'voice-added', kind: 'voice', title: '旁白' } }],
    },
  });
  await vi.waitFor(() => expect(worker.receipts).toHaveLength(1));
  worker.emit({
    type: 'tool_call',
    turnId,
    callId: 'pick',
    name: 'ask_user',
    args: { kind: 'pick_files', reason: '原会话素材' },
  });
  await vi.waitFor(() => expect(worker.receipts).toHaveLength(2));
  worker.emit({ type: 'stream_event', turnId, event: 'text', delta: '原会话流式回复 ' + secret });
}

it('切对话不关 Worker，插话、流式回复、修改卡、请求卡和压缩历史仍归原对话', async () => {
  const { workers, options, powerSave } = fixture();
  await withMediaWork(async (host) => {
    const work = await setup(host);
    const port = directorWorkPort(host['ctx'], work);
    const before = port.getWorkStateDigest();
    const { worker, turn, done } = await start(host, workers, '第一句');
    const id = turn.conversationId;
    await host.dispatch({ type: 'steer_prompt', text: '补充' });
    expect(worker.steerTurn).toHaveBeenCalledWith(turn.turnId, '补充');
    await host.dispatch({ type: 'create_conversation' });
    expect(host.getSnapshot().session).toMatchObject({
      prompting: false,
      runningConversationId: id,
      messages: [],
    });
    expect(powerSave.activeCount).toBe(1);
    expect(port.getWorkStateDigest()).toEqual(before);
    await cards(worker, turn.turnId);
    worker.finish(turn);
    await done;
    expect(powerSave.activeCount).toBe(0);
    expect(host.getSnapshot().session.messages).toEqual([]);
    expect(port.getWorkStateDigest()).toContain('pending');
    expect(JSON.stringify(port.readTranscript(id))).toContain('第一句');
    await host.dispatch({ type: 'select_conversation', conversationId: id });
    const messages = JSON.stringify(host.getSnapshot().session.messages);
    expect(messages).toContain('"text":"补充"');
    expect(messages).not.toContain('[插话]');
    expect(messages).toContain('原会话修改卡');
    expect(messages).toContain('原会话素材');
    expect(messages).toContain('原会话流式回复');
    expect(messages + JSON.stringify(port.readTranscript(id))).not.toContain(secret);
    await host.dispatch({ type: 'compact_session' });
    expect(JSON.stringify(port.readTranscript(id))).toContain('摘要');
    expect(workers).toHaveLength(1);
  }, options);
});

it('删除仍在生成的非活动对话只取消该回合，删除活动对话也不会残留历史', async () => {
  const { workers, options } = fixture();
  await withMediaWork(async (host) => {
    const work = await setup(host);
    const first = await start(host, workers, '线程甲');
    await host.dispatch({ type: 'create_conversation' });
    const second = await start(host, workers, '线程乙');
    for (const { turn, done } of [first, second]) {
      await host.dispatch({ type: 'delete_conversation', conversationId: turn.conversationId });
      await done;
      expect(work.editor.repo.index.getAgentTranscript(turn.conversationId)).toBeUndefined();
      expect(first.worker.pending.has(turn.turnId)).toBe(false);
      if (turn === first.turn) {
        expect(first.worker.pending.has(second.turn.turnId)).toBe(true);
        expect(host.getSnapshot().session.prompting).toBe(true);
      }
    }
    expect(workers).toHaveLength(1);
  }, options);
});

it('从另一对话切走整个作品后工具继续写入原库，别名提拔同一组句柄，摘要不泄露正文', async () => {
  const { workers, options, powerSave, confirmInterruptWork, adapter } = fixture();
  await withMediaWork(async (host, directory, root) => {
    const work = await setup(host);
    const { worker, turn, done } = await start(host, workers, '隐私内容');
    const { editor, acp, queue, mediaSession, analysis } = work;
    await host.dispatch({ type: 'create_conversation' });
    await host.dispatch({ type: 'create_work', directory: join(root, 'another'), title: '第二部' });
    expect(confirmInterruptWork).not.toHaveBeenCalled();
    expect(host.getSnapshot().backgroundWorks[0]).toMatchObject({
      workDirectory: directory,
      status: 'running',
      workId: work.workId,
    });
    expect(powerSave.activeCount).toBe(1);
    await cards(worker, turn.turnId);
    worker.finish(turn);
    await done;
    expect(host.getSnapshot().session.messages).toEqual([]);
    const background = host.getSnapshot().backgroundWorks;
    expect(background[0]).toMatchObject({ status: 'waiting_user', pendingCardCount: 2 });
    expect(JSON.stringify(background)).not.toMatch(/隐私内容|原会话|sk-synthetic/);
    expect(adapter.stop).toHaveBeenCalledWith(0);
    const alias = join(root, 'alias');
    symlinkSync(directory, alias, 'junction');
    const open = vi.spyOn(WorkRepository, 'open');
    try {
      await host.dispatch({ type: 'open_work', directory: alias });
      expect(open).not.toHaveBeenCalled();
    } finally {
      open.mockRestore();
    }
    expect(host['current']).toBe(work);
    expect(work.editor).toBe(editor);
    expect(work.acp).toBe(acp);
    expect(work.queue).toBe(queue);
    expect(work.mediaSession).toBe(mediaSession);
    expect(work.analysis).toBe(analysis);
    expect(host.getSnapshot().backgroundWorks).toEqual([]);
    await host.dispatch({ type: 'select_conversation', conversationId: turn.conversationId });
    expect(JSON.stringify(host.getSnapshot().session.messages)).toContain('原会话素材');
  }, options);
});

it('更新账号后不打断正在生成的回合，空闲后前后台旧进程自动回收并改用新 Key 和脱敏表', async () => {
  const { workers, options } = fixture();
  await withMediaWork(async (host, _directory, root) => {
    const work = await setup(host);
    const old = work.acp;
    const first = await start(host, workers, '更换前');
    await host.dispatch({ type: 'create_work', directory: join(root, 'another'), title: '第二部' });
    const second = await start(host, workers, '另一个作品');
    const apiKey = 'sk-synthetic-2';
    await host.dispatch({ type: 'save_builtin_provider', provider: { ...provider, apiKey } });
    expect(first.worker.pending.size + second.worker.pending.size).toBe(2);
    first.worker.finish(first.turn);
    second.worker.finish(second.turn);
    await Promise.all([first.done, second.done]);
    await vi.waitFor(() => expect(work.acp).not.toBe(old));
    expect(first.worker.pending.size + second.worker.pending.size).toBe(0);
    const next = await start(host, workers, '更换后');
    expect(next.worker).not.toBe(second.worker);
    expect(next.turn.config.apiKey).toBe(apiKey);
    next.worker.emit({
      type: 'stream_event',
      turnId: next.turn.turnId,
      event: 'text',
      delta: apiKey,
    });
    next.worker.finish(next.turn);
    await next.done;
    expect(JSON.stringify(host.getSnapshot())).not.toContain(apiKey);
  }, options);
});

it('前景更换通道不改后台工作实例的选择，回到原作品继续使用原模型', async () => {
  const { workers, options } = fixture();
  await withMediaWork(async (host, directory, root) => {
    const work = await setup(host);
    const original = work.acp;
    const { worker, turn, done } = await start(host, workers, '最初的通道');
    await host.dispatch({
      type: 'create_work',
      directory: join(root, 'another'),
      title: '外部通道作品',
    });
    await host.dispatch({ type: 'set_preferred_agent', preferredAgent: null });
    await expect(host.dispatch({ type: 'steer_prompt', text: '插话' })).rejects.toThrow(
      '当前对话没有可插话的回合',
    );
    await expect(host.dispatch({ type: 'compact_session' })).rejects.toThrow('不支持压缩');
    await host.dispatch({ type: 'open_work', directory });
    expect(host.getSnapshot().preferredAgent).toEqual(BUILTIN_DIRECTOR);
    expect(host['current']?.acp).toBe(original);
    await host.dispatch({ type: 'steer_prompt', text: '切回' });
    expect(worker.steerTurn).toHaveBeenCalledWith(turn.turnId, '切回');
    worker.finish(turn);
    await done;
  }, options);
});

it('握手前资源缺失也报告失败，下一轮重新尝试连接', async () => {
  const { workers, options } = fixture();
  const create = options.createBuiltinWorker;
  if (!create) throw new Error('缺少 Worker 工厂');
  const createBuiltinWorker = vi.fn(create).mockImplementationOnce(() => {
    throw new Error('缺少资源 ' + secret);
  });
  await withMediaWork(
    async (host) => {
      await setup(host);
      await expect(host.dispatch({ type: 'send_prompt', text: '启动' })).rejects.toThrow(
        '缺少资源 [已隐藏]',
      );
      expect(host.getSnapshot().session.connection.status).toBe('failed');
      expect(JSON.stringify(host.getSnapshot())).not.toContain(secret);
      const { worker, turn, done } = await start(host, workers, '重试');
      worker.finish(turn);
      await done;
      expect(host.getSnapshot().session.connection.status).toBe('ready');
    },
    { ...options, createBuiltinWorker },
  );
});

it('运行中保存路由或账号不打断后台制作，完成后自动按新配置重建宿主', async () => {
  const { workers, options } = fixture();
  await withMediaWork(async (host, directory, root) => {
    const work = await setup(host);
    const originalHost = work.acp;
    const { worker, turn, done } = await start(host, workers, '长任务');
    await host.dispatch({
      type: 'create_work',
      directory: join(root, 'foreground'),
      title: '前景作品',
    });
    expect(host.getSnapshot().backgroundWorks[0]?.status).toBe('running');
    await host.dispatch({
      type: 'save_builtin_routing',
      routing: {
        defaultModel: { providerId: 'one', modelId: 'text' },
        visionModel: 'auto',
      },
    });
    expect(worker.pending.has(turn.turnId)).toBe(true);
    expect(work.acp).toBe(originalHost);
    expect(host.getSnapshot().backgroundWorks[0]?.status).toBe('running');
    worker.finish(turn);
    await done;
    await vi.waitFor(() => expect(work.acp).not.toBe(originalHost));
    expect(host.getSnapshot().backgroundWorks[0]?.status).toBe('completed');
    await host.dispatch({ type: 'open_work', directory });
  }, options);
});

it('后台对话自动接受修改后同步刷新前台对话的待审卡状态', async () => {
  const { workers, options } = fixture();
  await withMediaWork(async (host) => {
    await setup(host);
    const first = await start(host, workers, '后台自动改稿');
    await host.dispatch({ type: 'create_conversation' });
    const fgWork = host['current'];
    if (!fgWork) throw new Error('缺少作品');
    const card = fgWork.editor.propose(
      {
        summary: '前台方案待审卡',
        commands: [
          { type: 'add_track', track: { id: 'shared-track', kind: 'voice', title: '前台轨' } },
        ],
        tunableParams: [],
        stagingScenePaths: [],
      },
      { plan: '前台方案' },
    );
    expect(card.status).toBe('pending');
    expect(card.planError).toBeUndefined();
    await host.dispatch({ type: 'set_agent_permission_mode', mode: 'auto' });
    first.worker.emit({
      type: 'tool_call',
      turnId: first.turn.turnId,
      callId: 'bg-auto',
      name: 'edit_timeline',
      args: {
        summary: '后台自动新增同 ID 轨道',
        commands: [
          { type: 'add_track', track: { id: 'shared-track', kind: 'voice', title: '后台轨' } },
        ],
      },
    });
    await vi.waitFor(() => expect(first.worker.receipts).toHaveLength(1));
    const refreshed = host
      .getSnapshot()
      .session.messages.flatMap((m) => m.items)
      .find((i) => i.kind === 'modification' && i.card.cardId === card.cardId);
    expect(refreshed?.kind === 'modification' ? refreshed.card.planError : undefined).toBeTruthy();
    first.worker.finish(first.turn);
    await first.done;
  }, options);
});

it('内置导演连续增量合并落库，工具、状态、插话和 done 前同步写出尾字', async () => {
  const { workers, options } = fixture();
  await withMediaWork(async (host) => {
    const { editor } = await setup(host);
    const { worker, turn, done } = await start(host, workers, '连续生成');
    const { turnId, conversationId } = turn;
    const append = vi.spyOn(editor.log, 'appendChunk');
    const send = (event: 'thinking' | 'text' | 'status' | 'done', delta: string) =>
      worker.emit({ type: 'stream_event', event, turnId, delta });
    const text = Array.from({ length: 200 }, (_, i) => `第${i}字`);
    const latest = () => editor.repo.index.lastMessage(conversationId);
    for (const delta of text) send('thinking', delta);
    worker.emit({ type: 'tool_call', turnId, callId: 'inspect', name: 'inspect_work', args: {} });
    expect(latest()?.items).toMatchObject([
      { kind: 'thought', text: text.join('') },
      { kind: 'tool_call', status: 'in_progress' },
    ]);
    await vi.waitFor(() => expect(worker.receipts).toHaveLength(1));
    const save = vi.spyOn(editor.repo.index, 'saveMessage');
    const broadcast = vi.fn();
    const unsubscribe = host.subscribe(broadcast);
    for (const delta of text) send('text', delta);
    send('done', '');
    unsubscribe();
    expect(save).toHaveBeenCalledOnce();
    expect(broadcast).toHaveBeenCalledOnce();
    expect(latest()?.items.at(-1)).toMatchObject({ kind: 'text', text: text.join('') });
    expect(append).toHaveBeenCalledTimes(2);
    send('text', '补充');
    send('status', '继续处理');
    expect(editor.log.state.messages.at(-2)?.items.at(-1)).toMatchObject({
      text: text.join('') + '补充',
    });
    send('text', '插话前');
    await host.dispatch({ type: 'steer_prompt', text: '重试' });
    // Worker 尚未取走插话，后续文字仍续写插话上方的同一段。
    const beforeSteer = () => editor.log.state.messages.at(-2);
    expect(beforeSteer()?.items.at(-1)).toMatchObject({ text: '插话前' });
    send('text', '最后');
    worker.emit({ type: 'usage_update', turnId, usage });
    expect(beforeSteer()?.items.at(-1)).toMatchObject({ text: '插话前最后' });
    send('text', '一句');
    worker.emit({ type: 'transcript_snapshot', turnId, transcript: [] });
    expect(beforeSteer()?.items.at(-1)).toMatchObject({ text: '插话前最后一句' });
    send('text', '。');
    worker.finish(turn);
    await done;
    expect(beforeSteer()).toMatchObject({
      status: 'completed',
      items: [{ text: '插话前最后一句。' }],
    });
  }, options);
});

it('内置导演取消前先同步保存所有未刷出的增量', async () => {
  const { workers, options } = fixture();
  await withMediaWork(async (host) => {
    const { editor, acp } = await setup(host);
    const { worker, turn, done } = await start(host, workers, '中止');
    const append = vi.spyOn(editor.log, 'appendChunk');
    const cancel = vi.spyOn(worker, 'cancelTurn');
    for (const delta of '取消之前的回复') {
      worker.emit({ type: 'stream_event', event: 'text', turnId: turn.turnId, delta });
    }
    await acp.cancelPrompt();
    await done;
    expect(append).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledBefore(cancel);
    expect(editor.repo.index.lastMessage(turn.conversationId)).toMatchObject({
      status: 'interrupted',
      items: [{ kind: 'text', text: '取消之前的回复' }],
    });
  }, options);
});

async function pendingTurn(worker: TestWorker, index: number, expected: string) {
  await vi.waitFor(() => expect(worker.requests[index]?.userMessage.text).toContain(expected));
  const request = worker.requests[index];
  if (!request) throw new Error('缺少排队回合');
  return request;
}

it('队列属于原对话，切走后请求卡回执优先，未送达插话在普通消息之前逐条发送', async () => {
  const { workers, options } = fixture();
  await withMediaWork(async (host) => {
    const work = await setup(host);
    const { worker, turn, done } = await start(host, workers, '进行中');
    const queue = (text: string) => host.dispatch({ type: 'queue_prompt', text });
    const session = () => host.getSnapshot().session;
    await queue('排队甲');
    await queue('排队乙');
    const id = session().queuedPrompts?.[0]?.id;
    await expect(host.dispatch({ type: 'send_queued_prompt', id })).rejects.toThrow('当前回合结束');
    work.acp.replyToUserRequest('请求回执一', []);
    work.acp.replyToUserRequest('请求回执二', []);
    await host.dispatch({ type: 'steer_prompt', text: '补充一' });
    await host.dispatch({ type: 'steer_prompt', text: '补充二' });
    const originals = session().messages.slice(-2);
    await host.dispatch({ type: 'create_conversation' });
    expect(session()).toMatchObject({ prompting: false, queuedPrompts: [], queuePaused: false });
    await expect(host.dispatch({ type: 'remove_queued_prompt', id })).rejects.toThrow(
      '已发送或已移除',
    );
    worker.emit({ type: 'stream_event', turnId: turn.turnId, event: 'text', delta: '首轮末句' });
    worker.finish(turn, 'stop', ['补充一', '补充二']);
    await done;
    const order = ['请求回执一', '请求回执二', '补充一', '补充二', '排队甲', '排队乙'];
    for (const [i, text] of order.entries()) {
      const request = await pendingTurn(worker, i + 1, text);
      expect(worker.pending.size).toBe(1);
      expect(request.conversationId).toBe(turn.conversationId);
      expect(session()).toMatchObject({
        prompting: false,
        runningConversationIds: [turn.conversationId],
        queuedPrompts: [],
      });
      const delta = '回复' + text;
      worker.emit({ type: 'stream_event', turnId: request.turnId, event: 'text', delta });
      worker.finish(request);
    }
    await vi.waitFor(() => expect(session().runningConversationIds).toBeUndefined());
    await host.dispatch({ type: 'select_conversation', conversationId: turn.conversationId });
    expect(session()).toMatchObject({ queuedPrompts: [], queuePaused: false, queuedSteerCount: 0 });
    const history = session().messages;
    expect(history).toHaveLength(2 + order.length * 2);
    expect(history[1]).toMatchObject({ turnId: turn.turnId, items: [{ text: '首轮末句' }] });
    for (const [i, text] of order.entries()) {
      const turnId = worker.requests[i + 1]?.turnId;
      const user = history[2 * i + 2];
      expect(user).toMatchObject({ role: 'user', turnId, items: [{ text }] });
      if (i === 2 || i === 3) expect(user?.id).toBe(originals[i - 2]?.id);
      expect(history[2 * i + 3]).toMatchObject({
        role: 'agent',
        turnId,
        items: [{ text: '回复' + text }],
      });
    }
  }, options);
});

it('停止和模型失败保留未确认的插话；选发、普通发送都恢复，同一条不会重复出队', async () => {
  const { workers, options } = fixture();
  await withMediaWork(async (host) => {
    await setup(host);
    const session = () => host.getSnapshot().session;
    const { worker, turn, done } = await start(host, workers, '第一轮');
    await host.dispatch({ type: 'queue_prompt', text: '剩下的' });
    await host.dispatch({ type: 'queue_prompt', text: '选发' });
    await host.dispatch({ type: 'steer_prompt', text: '已送达' });
    worker.emit({ type: 'steer_drained', turnId: turn.turnId, count: 1 });
    await host.dispatch({ type: 'steer_prompt', text: '被停止' });
    const stopped = session().messages.at(-1)?.id;
    await host.dispatch({ type: 'cancel_prompt' });
    await done;
    expect(session()).toMatchObject({
      queuePaused: true,
      queuedSteerCount: 0,
      queuedPrompts: [{ text: '被停止' }, { text: '剩下的' }, { text: '选发' }],
    });
    const id = session().queuedPrompts?.[2]?.id;
    await expect(host.dispatch({ type: 'steer_queued_prompt', id })).rejects.toThrow('没有可插话');
    const send = host.dispatch({ type: 'send_queued_prompt', id });
    const second = await pendingTurn(worker, 1, '选发');
    expect(session().queuePaused).toBe(false);
    await host.dispatch({ type: 'steer_prompt', text: '未消费' });
    // 两条同文引导只剩最后一条未消费，不能给已送达的第一条绑定回合。
    const delivered = session().messages.at(-1);
    await host.dispatch({ type: 'steer_prompt', text: '未消费' });
    const failed = session().messages.at(-1)?.id;
    worker.finish(second, 'error', ['未消费']);
    await expect(send).rejects.toThrow('模型响应失败');
    expect(session()).toMatchObject({
      queuePaused: true,
      queuedPrompts: [{ text: '未消费' }, { text: '被停止' }, { text: '剩下的' }],
    });
    const manual = await start(host, workers, '重新开始');
    expect(session().queuePaused).toBe(false);
    worker.finish(manual.turn);
    await manual.done;
    for (const [index, text] of ['未消费', '被停止', '剩下的'].entries())
      worker.finish(await pendingTurn(worker, 3 + index, text));
    await vi.waitFor(() => expect(session().prompting).toBe(false));
    expect(session().queuedPrompts).toEqual([]);
    const users = session().messages.filter((m) => m.role === 'user');
    expect(users.slice(-3)).toMatchObject([
      { id: failed, turnId: worker.requests[3]?.turnId },
      { id: stopped, turnId: worker.requests[4]?.turnId },
      { items: [{ text: '剩下的' }] },
    ]);
    expect(users.filter((m) => !m.turnId)).toMatchObject([
      { items: [{ text: '已送达' }] },
      delivered,
    ]);
  }, options);
});

it('仅纯文字能转插话，快照隐藏密钥和附件，删除后不再发送，排队期间移除的片段不带入新轮', async () => {
  const { workers, options } = fixture();
  await withMediaWork(async (host) => {
    const work = await setup(host);
    const session = () => host.getSnapshot().session;
    applyFixture(host, { type: 'add_clip', trackId: 'voice', clip: voiceClip('临时片段', '测试') });
    const { worker, turn, done } = await start(host, workers, '开始');
    const queue = (extra: object) =>
      host.dispatch({ type: 'queue_prompt', text: '普通', ...extra });
    await queue({ text: '马上调整' + secret });
    await queue({ attachments: [{ kind: 'document', name: '文稿', text: '附件正文' }] });
    await queue({ skills: ['explainer'] });
    await queue({ references: [{ kind: 'clip', clipId: '临时片段' }] });
    await queue({ selection: { frameIndex: 0, aspectRatio: '16:9' } });
    await queue({
      voiceNote: { workId: work.workId, conversationId: turn.conversationId, frameIndex: 0 },
    });
    expect(JSON.stringify(session())).not.toContain(secret);
    expect(JSON.stringify(session())).not.toContain('附件正文');
    expect(session().messages).toHaveLength(1);
    const [first, ...rest] = session().queuedPrompts ?? [];
    expect(first).toMatchObject({
      textOnly: true,
      text: '马上调整[已隐藏]',
      skillCount: 0,
      hasAttachments: false,
    });
    expect(rest[0]?.hasAttachments).toBe(true);
    expect(rest[1]?.skillCount).toBe(1);
    for (const item of rest) {
      expect(item.textOnly).toBe(false);
      await expect(host.dispatch({ type: 'steer_queued_prompt', id: item.id })).rejects.toThrow(
        '只有纯文字',
      );
      await host.dispatch({ type: 'remove_queued_prompt', id: item.id });
    }
    await host.dispatch({ type: 'steer_queued_prompt', id: first?.id });
    expect(worker.steerTurn).toHaveBeenCalledWith(turn.turnId, '马上调整[已隐藏]');
    worker.emit({ type: 'steer_drained', turnId: turn.turnId, count: 1 });
    expect(session().queuedPrompts).toEqual([]);
    await queue({
      text: '下一轮',
      references: [{ kind: 'clip', clipId: '临时片段' }],
      attachments: [{ kind: 'document', name: '文稿', text: '附件正文' }],
    });
    applyFixture(host, { type: 'remove_clip', clipId: '临时片段' });
    worker.finish(turn);
    await done;
    const next = await pendingTurn(worker, 1, '附件正文');
    expect(next.userMessage.text).not.toContain('临时片段');
    worker.finish(next);
    await vi.waitFor(() => expect(session().prompting).toBe(false));
    expect(worker.requests).toHaveLength(2);
  }, options);
});

it('删除对话和关闭作品销毁对应内存队列，未发送消息不进入历史或转录', async () => {
  const { workers, options } = fixture();
  await withMediaWork(async (host, directory) => {
    const work = await setup(host);
    const { turn, done } = await start(host, workers, '待删除');
    await host.dispatch({ type: 'queue_prompt', text: '消息一' });
    const deleted = work.acp.promptQueue;
    await host.dispatch({ type: 'create_conversation' });
    await host.dispatch({ type: 'delete_conversation', conversationId: turn.conversationId });
    await done;
    expect(deleted?.snapshot().queuedPrompts).toEqual([]);
    const second = await start(host, workers, '待关闭');
    await host.dispatch({ type: 'queue_prompt', text: '消息二' });
    const closed = work.acp.promptQueue;
    await host.dispatch({ type: 'cancel_prompt' });
    await second.done;
    const db = work.editor.repo.index;
    expect(
      JSON.stringify([
        db.messages(second.turn.conversationId),
        db.getAgentTranscript(second.turn.conversationId),
      ]),
    ).not.toContain('消息二');
    await host.dispatch({ type: 'close_work' });
    expect(closed?.snapshot()).toEqual({ queuedPrompts: [], queuePaused: false });
    await host.dispatch({ type: 'open_work', directory });
    expect(host.getSnapshot().session).toMatchObject({ queuedPrompts: [], queuePaused: false });
  }, options);
});
