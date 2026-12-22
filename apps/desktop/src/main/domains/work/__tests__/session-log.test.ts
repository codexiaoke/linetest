import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { basicDomain } from '../../../infra/ports.js';
import { SessionLog, WorkRepository } from '../index.js';

let repo: WorkRepository;
let log: SessionLog;
const changed = vi.fn();

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'lt-session-'));
  repo = WorkRepository.create(dir, basicDomain.create('会话隔离', '16:9'));
  changed.mockClear();
  log = new SessionLog(repo.index, changed);
});

afterEach(() => {
  repo.close();
  rmSync(repo.directory, { recursive: true, force: true });
});

it('旧入口切回运行中的对话后仍在原回合追加并结束，空白对话不继承生成状态', () => {
  log.setPrompting(true);
  const turnId = log.startTurn('第一轮');
  const a = log.state.activeConversationId;
  if (!a) throw new Error('缺少首轮对话');
  log.chunk('text', '前');
  const b = log.createConversation();
  expect(log.state.prompting).toBe(false);
  expect(log.state.runningConversationId).toBe(a);
  log.selectConversation(a);
  expect(log.state.prompting).toBe(true);
  log.chunk('text', '后');
  log.finishTurn('completed');
  log.setPrompting(false);
  expect(log.state.runningConversationId).toBeUndefined();
  expect(repo.index.messages(a).at(-1)).toMatchObject({
    turnId,
    status: 'completed',
    items: [{ kind: 'text', text: '前后' }],
  });
  expect(repo.index.messages(b)).toEqual([]);
});

it('浏览 B 时，A 的流、工具、计划、请求卡和终态只写入 A，切回可见完整回合', () => {
  const a = log.createConversation();
  log.setConversationPrompting(a, true);
  const turnId = log.beginConversationTurn(
    a,
    '找素材',
    [{ kind: 'asset', assetId: 'clip', label: '片头' }],
    {
      skills: [{ id: 'intro', label: '开头' }],
      attachments: [{ kind: 'image', name: '示意图' }],
    },
  );
  log.appendChunk(a, 'thought', '先查');
  const b = log.createConversation();
  log.add('user', { kind: 'text', text: '只看 B' });
  const visible = log.state.messages;
  const original = structuredClone(visible);
  const redact = (text: string) => text.replace('secret', '***');
  changed.mockClear();
  log.appendChunk(a, 'thought', '看');
  log.appendChunk(a, 'text', '密钥 sec', redact);
  log.appendChunk(a, 'text', 'ret', redact);
  log.upsertConversationToolCall(a, { toolCallId: 'search', title: '查找' });
  log.setConversationPlan(a, [{ content: '找图', status: 'in_progress' }]);
  log.upsertConversationToolCall(a, {
    toolCallId: 'search',
    status: 'completed',
    outputText: '一张',
  });
  log.setConversationPlan(a, [{ content: '找图', status: 'completed' }]);
  log.appendConversationUserRequest(a, {
    kind: 'user_request',
    requestId: 'pick',
    reason: '补充素材',
    request: { type: 'pick_files', accept: ['image'], multiple: false },
    status: 'pending',
  });
  expect(() => log.userRequest('pick')).toThrow(/不存在/);
  expect(log.state).toMatchObject({
    activeConversationId: b,
    runningConversationId: a,
    prompting: false,
  });
  expect(log.state.conversations.find((c) => c.id === a)).toMatchObject({
    title: '找素材',
    messageCount: 2,
  });
  log.finishConversationTurn(a, 'completed');
  log.setConversationPrompting(a, false);
  expect(changed).toHaveBeenCalled();
  expect(log.state.runningConversationId).toBeUndefined();
  expect(log.state.messages).toBe(visible);
  expect(log.state.messages).toEqual(original);
  expect(repo.index.messages(b)).toEqual(original);
  const saved = repo.index.messages(a);
  expect(saved).toMatchObject([
    {
      role: 'user',
      turnId,
      references: [{ label: '片头' }],
      skills: [{ id: 'intro' }],
      attachments: [{ name: '示意图' }],
    },
    {
      role: 'agent',
      turnId,
      status: 'completed',
      completedAt: expect.any(String),
      items: [
        { kind: 'thought', text: '先查看' },
        { kind: 'text', text: '密钥 ***' },
        { kind: 'tool_call', title: '查找', status: 'completed', outputText: '一张' },
        { kind: 'plan', entries: [{ content: '找图', status: 'completed' }] },
        { kind: 'user_request', requestId: 'pick' },
      ],
    },
  ]);
  log.selectConversation(a);
  expect(log.state.messages).toEqual(saved);
  expect(log.userRequest('pick').card.status).toBe('pending');
  expect(log.state.prompting).toBe(false);
});

it('两条对话可并发使用相同工具 ID，切换视图和结算都按各自的回合定位', () => {
  const a = log.createConversation();
  const b = log.createConversation();
  log.setConversationPrompting(a, true);
  const turnA = log.beginConversationTurn(a, '后台 A');
  log.upsertConversationToolCall(a, { toolCallId: 'one', title: '工具 A' });
  expect(log.state.messages).toEqual([]);
  log.setPrompting(true);
  const turnB = log.startTurn('前台 B');
  log.upsertToolCall({ toolCallId: 'one', title: '工具 B' });
  expect(log.state.runningConversationId).toBe(b);
  expect(log.state.runningConversationIds).toEqual([a, b]);
  log.selectConversation(a);
  expect(log.state).toMatchObject({
    prompting: true,
    runningConversationId: a,
    runningConversationIds: [a, b],
  });
  log.chunk('text', '恢复 A');
  log.upsertConversationToolCall(b, { toolCallId: 'one', outputText: '仅 B' });
  log.finishConversationTurn(b, 'interrupted');
  log.setConversationPrompting(b, false);
  expect(log.state).toMatchObject({
    prompting: true,
    runningConversationId: a,
    runningConversationIds: [a],
  });
  expect(log.state.messages.at(-1)).toMatchObject({
    turnId: turnA,
    status: 'running',
    items: [{ title: '工具 A', status: 'in_progress' }, { text: '恢复 A' }],
  });
  log.finishTurn('completed');
  log.setPrompting(false);
  expect(repo.index.messages(a).at(-1)?.items[0]).toMatchObject({
    title: '工具 A',
    status: 'completed',
  });
  log.selectConversation(b);
  expect(log.state.messages.at(-1)).toMatchObject({
    turnId: turnB,
    status: 'interrupted',
    items: [{ title: '工具 B', status: 'failed', outputText: '仅 B' }],
  });
});

it('后台新增消息的持久化回调得到原 ID，首个回复前失败也只结算目标对话', () => {
  const a = log.createConversation();
  log.beginConversationTurn(a, '未收到回复');
  const b = log.createConversation();
  const messageId = log.addToConversation(
    a,
    'system',
    { kind: 'text', text: '连接失败' },
    (message, id) => {
      expect(id).toBe(a);
      repo.index.saveMessage(message, id);
    },
  );
  log.finishConversationTurn(a, 'failed');
  expect(repo.index.messages(a)).toMatchObject([
    { role: 'user', status: 'failed' },
    { role: 'system', id: messageId },
  ]);
  expect(log.state.conversations.find((c) => c.id === a)?.messageCount).toBe(2);
  expect(repo.index.messages(b)).toEqual([]);
  expect(log.state.messages).toEqual([]);
});

it('删除后台或清空当前对话后不残留运行标记，迟到片段不能复活被删消息', () => {
  const a = log.createConversation();
  log.setPrompting(true);
  log.startTurn('A');
  const b = log.createConversation();
  log.setPrompting(true);
  log.startTurn('B');
  log.clearMessages();
  expect(log.state).toMatchObject({
    activeConversationId: b,
    prompting: false,
    runningConversationId: a,
  });
  log.deleteConversation(a);
  expect(log.state.runningConversationId).toBeUndefined();
  expect(() => log.appendChunk(a, 'text', '迟到')).toThrow(/会话不存在/);
  log.finishConversationTurn(a, 'failed');
  expect(repo.index.messages()).toEqual([]);
  log.add('agent', { kind: 'text', text: '新消息' });
  expect(log.state.messages[0]?.turnId).toBeUndefined();
  log.setPrompting(true);
  log.deleteConversation(b);
  expect(log.state.activeConversationId).toBeUndefined();
  expect(log.state.runningConversationId).toBeUndefined();
  expect(log.state.prompting).toBe(false);
});

it('用量和补充指令数量先校验再广播，不写入聊天记录', () => {
  const usage = {
    inputTokens: 6,
    outputTokens: 2,
    cacheReadTokens: 1,
    cacheWriteTokens: 0,
    contextTokens: 8,
    contextWindow: 10,
    contextUsedRatio: 0.8,
  };
  log.setUsage(usage);
  log.setQueuedSteerCount(3);
  expect(log.state).toMatchObject({ usage, queuedSteerCount: 3 });
  expect(() => log.setQueuedSteerCount(-1)).toThrow();
  expect(() => log.setUsage({ ...usage, inputTokens: -1 })).toThrow();
  expect(changed).toHaveBeenCalledTimes(2);
  expect(repo.index.messages()).toEqual([]);
});

it('切换对话时只显示各自的用量和排队数，清空后不再沿用', () => {
  const a = log.createConversation();
  const usage = {
    inputTokens: 8,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    contextTokens: 8,
    contextWindow: 10,
    contextUsedRatio: 0.8,
  };
  log.setUsage(usage);
  log.setQueuedSteerCount(1);
  const b = log.createConversation();
  expect(log.state.usage).toBeUndefined();
  expect(log.state.queuedSteerCount).toBeUndefined();
  log.setQueuedSteerCount(2);
  log.setQueuedSteerCount(0, a);
  log.setUsage({ ...usage, modelId: 'bg' }, a);
  expect(log.state.usage).toBeUndefined();
  expect(log.state.queuedSteerCount).toBe(2);
  log.selectConversation(a);
  expect(log.state).toMatchObject({ usage: { ...usage, modelId: 'bg' }, queuedSteerCount: 0 });
  log.clearMessages();
  expect(log.state.usage).toBeUndefined();
  expect(log.state.queuedSteerCount).toBeUndefined();
  log.selectConversation(b);
  expect(log.state.queuedSteerCount).toBe(2);
});

it('空对话标识不能匹配其他对话的工具调用或清空全库', () => {
  const id = log.createConversation();
  log.upsertToolCall({ toolCallId: 'one', title: '本对话' });
  const before = repo.index.messages(id);
  expect(() => log.upsertConversationToolCall('', { toolCallId: 'one', title: '覆盖' })).toThrow(
    /会话不存在/,
  );
  repo.index.clearMessages('');
  expect(repo.index.messages(id)).toEqual(before);
});

it.each(['前台', '后台'])('%s对话插话送达前不切断正在写的句子，送达后的回复另起一段', (place) => {
  const id = log.createConversation();
  log.setConversationPrompting(id, true);
  log.beginConversationTurn(id, '你能做什么');
  log.appendChunk(id, 'text', '添加背景');
  if (place === '后台') log.createConversation();
  for (const [index, text] of ['搜索', '再快些'].entries()) {
    log.setQueuedSteerCount(index + 1, id);
    log.addToConversation(id, 'user', { kind: 'text', text });
  }
  log.appendChunk(id, 'text', '音乐');
  log.appendChunk(id, 'text', '。');
  const texts = () =>
    repo.index
      .messages(id)
      .map((m) => m.items.map((item) => (item.kind === 'text' ? item.text : item.kind)).join());
  expect(texts()).toEqual(['你能做什么', '添加背景音乐。', '搜索', '再快些']);
  log.setQueuedSteerCount(0, id);
  log.appendChunk(id, 'text', '好的，');
  log.appendChunk(id, 'text', '这就搜。');
  expect(texts()).toEqual(['你能做什么', '添加背景音乐。', '搜索', '再快些', '好的，这就搜。']);
  log.finishConversationTurn(id, 'completed');
  expect(repo.index.messages(id).at(-1)?.status).toBe('completed');
});

it('插话后先调用工具再写文字时，新文字不会越过插话接回旧段落', () => {
  const id = log.createConversation();
  log.beginConversationTurn(id, '开始');
  log.appendChunk(id, 'text', '先看素材。');
  log.addToConversation(id, 'user', { kind: 'text', text: '换暖色' });
  log.upsertConversationToolCall(id, { toolCallId: 'read', title: '读取' });
  log.appendChunk(id, 'text', '看完了。');
  expect(repo.index.messages(id).map((m) => m.items.map((item) => item.kind))).toEqual([
    ['text'],
    ['text'],
    ['text'],
    ['tool_call', 'text'],
  ]);
});

it.each(['前台', '后台'])(
  '%s引导转回合后续写、同号工具与本轮新插话都留在下一条引导上方',
  (place) => {
    const id = log.createConversation();
    log.beginConversationTurn(id, '最初');
    log.upsertConversationToolCall(id, { toolCallId: 'same', title: '第一轮' });
    const first = log.addToConversation(id, 'user', { kind: 'text', text: '甲' });
    const second = log.addToConversation(id, 'user', { kind: 'text', text: '乙' });
    log.appendChunk(id, 'text', '第一轮尾句');
    log.finishConversationTurn(id, 'completed');
    if (place === '后台') log.createConversation();
    const turnId = log.beginConversationTurn(id, '甲', undefined, {
      steerMessageId: first,
      queuedSteerIds: [second],
    });
    log.appendChunk(id, 'thought', '先看看');
    log.upsertConversationToolCall(id, { toolCallId: 'same', title: '第二轮' });
    log.appendChunk(id, 'text', '第一');
    log.setQueuedSteerCount(1, id);
    log.addToConversation(id, 'user', { kind: 'text', text: '即时插话' });
    log.appendChunk(id, 'text', '句');
    log.setQueuedSteerCount(0, id);
    log.appendChunk(id, 'text', '回应插话');
    log.finishConversationTurn(id, 'completed');
    log.selectConversation(id);
    expect(log.state.messages).toEqual(repo.index.messages(id));
    expect(log.state.messages).toMatchObject([
      { role: 'user' },
      { items: [{ kind: 'tool_call', title: '第一轮' }] },
      { items: [{ text: '第一轮尾句' }] },
      { id: first, turnId },
      {
        turnId,
        items: [{ kind: 'thought' }, { kind: 'tool_call', title: '第二轮' }, { text: '第一句' }],
      },
      { role: 'user', items: [{ text: '即时插话' }] },
      { turnId, items: [{ text: '回应插话' }], status: 'completed' },
      { id: second },
    ]);
  },
);

it('关联回合时索引写入失败，原消息与顺序回滚，重试仍能复用同一 ID', () => {
  const id = log.createConversation();
  log.startTurn('第一轮');
  const steerMessageId = log.add('user', { kind: 'text', text: '插话' });
  log.chunk('text', '第一轮回复');
  log.finishTurn('completed');
  const before = repo.index.messages(id);
  vi.spyOn(repo.index, 'updateConversation').mockImplementationOnce(() => {
    throw Error('中断');
  });
  const begin = () => log.startTurn('插话', undefined, { steerMessageId });
  expect(begin).toThrow('中断');
  expect(repo.index.messages(id)).toEqual(before);
  expect(log.state.messages).toEqual(before);
  const turnId = begin();
  expect(log.state.messages.at(-1)).toMatchObject({ id: steerMessageId, turnId });
  expect(log.state.messages).toHaveLength(3);
});

it('未送达的引导转为新回合或再次引导时，从转入时刻计时，不含排队等待', () => {
  vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z'), toFake: ['Date'] });
  try {
    log.startTurn('第一轮');
    const steerMessageId = log.add('user', { kind: 'text', text: '插话' });
    vi.setSystemTime(new Date('2026-01-01T00:05:00Z'));
    log.finishTurn('completed');
    log.startTurn('插话', undefined, { steerMessageId });
    expect(log.state.messages.at(-1)).toMatchObject({
      id: steerMessageId,
      createdAt: '2026-01-01T00:05:00.000Z',
      items: [{ text: '插话', createdAt: '2026-01-01T00:00:00.000Z' }],
    });
    const queued = log.add('user', { kind: 'text', text: '再补一句' });
    vi.setSystemTime(new Date('2026-01-01T00:09:00Z'));
    log.recordSteer('再补一句', queued);
    expect(log.state.messages.at(-1)).toMatchObject({
      id: queued,
      createdAt: '2026-01-01T00:09:00.000Z',
    });
  } finally {
    vi.useRealTimers();
  }
});

it.each(['前台', '后台'])('%s首段之前再次引导，送达后的文字与送达前的回复仍分段', (place) => {
  const id = log.createConversation();
  log.startTurn('原回合');
  const first = log.add('user', { kind: 'text', text: '甲' });
  const second = log.add('user', { kind: 'text', text: '乙' });
  log.finishTurn('completed');
  const turnId = log.startTurn('甲', undefined, {
    steerMessageId: first,
    queuedSteerIds: [second],
  });
  if (place === '后台') log.createConversation();
  expect(log.recordSteer('乙', second, id)).toBe(second);
  log.setQueuedSteerCount(1, id);
  log.appendChunk(id, 'text', '回应甲');
  log.setQueuedSteerCount(0, id);
  log.appendChunk(id, 'text', '回应乙');
  log.finishConversationTurn(id, 'completed');
  log.selectConversation(id);
  expect(log.state.messages).toEqual(repo.index.messages(id));
  expect(log.state.messages.slice(1)).toMatchObject([
    { id: first, turnId },
    { id: second },
    { turnId, items: [{ text: '回应甲' }] },
    { turnId, items: [{ text: '回应乙' }], status: 'completed' },
  ]);
});
