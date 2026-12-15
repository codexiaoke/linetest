import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BuiltinProviderAccountSchema, IMAGE_INPUT_NOTICE } from '@linetest/contracts';
import {
  AgentTranscriptRecordSchema,
  SessionLog,
  WorkRepository,
} from '../../domains/work/index.js';
import { coreDomain } from '../../infra/ports.js';
import { builtInDirectorSkills } from '../session/skills-loader.js';
import type { DirectorWorkPort, DirectorRuntime } from '../runtime/index.js';
import { BuiltinDirectorHost, type DirectorWorker } from '../builtin/engine/index.js';
import {
  compactMessages,
  needsCompaction,
  snapshot,
  userText,
  restoreTranscript,
} from '../builtin/worker-context.js';
import type {
  WorkerTurnEvent,
  WorkerPayload,
  WorkerTurn,
  WorkerToolResult,
  WorkerVision,
} from '../builtin/worker-protocol.js';
import type { WorkerState } from '../builtin/worker-host.js';

vi.mock('electron', () => ({}));
const secret = 'sk-synthetic-1';
const model = { id: 'text', reasoning: true, supportsImages: false, contextWindow: 32000 };
const first = BuiltinProviderAccountSchema.parse({
  id: 'a',
  provider: 'custom',
  name: '文字模型',
  apiKey: secret,
  baseUrl: 'https://example.invalid/v1',
  customModels: [model],
});
const second = BuiltinProviderAccountSchema.parse({
  ...first,
  id: 'b',
  name: '视觉模型',
  apiKey: 'sk-synthetic-2',
  customModels: [{ ...model, id: 'vision', supportsImages: true }],
});
const usage = {
  inputTokens: 10,
  outputTokens: 2,
  cacheReadTokens: 6,
  cacheWriteTokens: 1,
  contextWindow: 32000,
  contextTokens: 19,
  contextUsedRatio: 19 / 32000,
};
type Input = WorkerPayload<WorkerTurn>;
type End = Extract<WorkerTurnEvent, { type: 'turn_ended' }>;
const ack = async () => ({ type: 'ack' as const, id: 1 });

class TestWorker implements DirectorWorker {
  readonly requests: Input[] = [];
  readonly receipts: WorkerPayload<WorkerToolResult>[] = [];
  readonly images: WorkerPayload<WorkerVision>[] = [];
  readonly listeners = new Set<(event: WorkerTurnEvent) => void>();
  readonly pending = new Map<string, (result: End) => void>();
  constructor(readonly state: (value: WorkerState) => void) {}
  async start() {
    return {
      type: 'pong' as const,
      id: 1,
      piAiVersion: '1.9.0',
      cleanEnv: true,
      netFetchAvailable: true,
      agentCoreAvailable: true,
      providers: [],
    };
  }
  subscribeTurnEvents(listener: (event: WorkerTurnEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(event: WorkerTurnEvent) {
    for (const listener of this.listeners) listener(event);
  }
  async startTurn(request: Input) {
    this.requests.push(request);
    this.emit({ type: 'turn_started', turnId: request.turnId });
    return new Promise<End>((resolve) => this.pending.set(request.turnId, resolve));
  }
  finish(request: Input, stopReason: End['stopReason'] = 'stop', undeliveredSteers?: string[]) {
    const { turnId } = request;
    const finalTranscript = [
      ...request.transcript,
      ...snapshot([
        userText(request.userMessage.text),
        userText('回复 ' + secret + ' sk-synthetic-2'),
      ]),
    ];
    this.emit({ type: 'transcript_snapshot', turnId, transcript: finalTranscript });
    this.emit({ type: 'usage_update', turnId, usage });
    this.pending.get(turnId)?.({
      type: 'turn_ended',
      turnId,
      id: 1,
      finalTranscript,
      stopReason,
      usage,
      ...(undeliveredSteers?.length ? { undeliveredSteers } : {}),
    });
    this.pending.delete(turnId);
  }
  async cancelTurn(turnId: string) {
    const request = this.requests.find((r) => r.turnId === turnId);
    if (request) this.finish(request, 'aborted');
    return ack();
  }
  steerTurn = vi.fn(ack);
  async sendToolResult(result: WorkerPayload<WorkerToolResult>) {
    this.receipts.push(result);
    return ack();
  }
  async visionAnalyze(request: WorkerPayload<WorkerVision>) {
    this.images.push(request);
    return { type: 'vision_result' as const, id: 2, report: '主体位于右侧 ' + secret };
  }
  async compactTurn() {
    return {
      type: 'compact_result' as const,
      id: 1,
      summary: '摘要',
      transcript: snapshot([userText('摘要')]),
    };
  }
  async dispose() {
    this.state('disposed');
  }
}

let repo: WorkRepository;
let log: SessionLog;
let work: DirectorWorkPort;
let host: DirectorRuntime;
let id: string;
let workers: TestWorker[];
function create(visionModel: 'auto' | null = 'auto') {
  return new BuiltinDirectorHost(work, {
    builtinProviders: [first, second],
    builtinRouting: { visionModel },
    createWorker: (state) => {
      const worker = new TestWorker(state);
      workers.push(worker);
      return worker;
    },
  });
}
function current() {
  const worker = workers.at(-1);
  if (!worker) throw new Error('没有启动');
  return worker;
}
async function request(index = 0) {
  await vi.waitFor(() => expect(current().requests[index]).toBeDefined());
  const result = current().requests[index];
  if (!result) throw new Error('没有对话');
  return result;
}
beforeEach(() => {
  workers = [];
  const root = mkdtempSync(join(tmpdir(), 'lt-director-'));
  repo = WorkRepository.create(root, coreDomain.create('测试', '16:9'));
  log = new SessionLog(repo.index, () => {});
  id = log.createConversation();
  work = {
    workDirectory: root,
    log,
    skills: builtInDirectorSkills(),
    getPermissionMode: () => 'approval_required',
    getActiveConversationId: () => log.state.activeConversationId,
    getWebResearchConfig: () => ({ enabled: true }),
    getWorkStateDigest: () => 'clip-a locked',
    isDisclosureAccepted: () => true,
    readTranscript: (conversation) => repo.index.getAgentTranscript(conversation),
    saveTranscript: (record) => repo.index.saveAgentTranscript(record),
    deleteTranscript: (conversation) => repo.index.deleteAgentTranscript(conversation),
    resolveTurnReferences: (refs) => ({
      references: refs.map((ref) => ({ ...ref, label: '宿主标题' })),
      text: '引用片段',
    }),
    listPluginTools: () => [],
    executeVideoTool: async () => ({
      frames: [{ frameIndex: 0, image: { mimeType: 'image/png', data: 'QUJD' }, issues: [] }],
    }),
  };
  host = create();
});
afterEach(async () => {
  await host.close();
  repo.close();
  rmSync(repo.directory, { recursive: true, force: true });
});

it('用户未确认数据说明前不启动；切换对话后工具、用量和中断结算仍归原对话', async () => {
  work.isDisclosureAccepted = () => false;
  await expect(host.prompt('开始')).rejects.toThrow('数据发送说明');
  expect(workers).toHaveLength(0);
  work.isDisclosureAccepted = () => true;
  const pending = host.prompt('开工 ' + secret, {
    references: [{ kind: 'clip', clipId: 'clip-a' }],
    skills: ['explainer'],
    attachments: [
      { kind: 'document', name: '文稿', text: '脚本内容' },
      { kind: 'image', name: '图片', data: 'QUJD', mimeType: 'image/png' },
    ],
  });
  const turn = await request();
  expect(turn.userMessage.text).toContain('脚本内容');
  expect(turn.userMessage.text).toContain('用户指定技能');
  expect(turn.userMessage.text).toContain('引用片段');
  expect(turn.userMessage.text).toContain('主体位于右侧');
  expect(turn.userMessage.images).toBeUndefined();
  expect(turn.userMessage.text).not.toContain(secret);
  expect(current().images[0]?.visionConfig.model).toBe('vision');
  const b = log.createConversation();
  const { turnId } = turn;
  current().emit({ type: 'stream_event', turnId, event: 'thinking', delta: '检查中' });
  current().emit({
    type: 'tool_call',
    turnId,
    callId: 'call',
    name: 'preview',
    args: { mode: 'frames', frameIndices: [0] },
  });
  await vi.waitFor(() => expect(current().receipts).toHaveLength(1));
  expect(JSON.stringify(current().receipts)).not.toContain('QUJD');
  expect(current().images).toHaveLength(2);
  current().emit({ type: 'stream_event', turnId, event: 'text', delta: '完成 ' + secret });
  current().finish(turn);
  await pending;
  expect(log.state.messages).toEqual([]);
  expect(work.readTranscript(b)).toBeUndefined();
  expect(log.state.usage).toBeUndefined();
  log.selectConversation(id);
  expect(log.state.usage).toMatchObject({ ...usage, providerId: 'a' });
  const state = JSON.stringify(log.state);
  expect(state).toContain('宿主标题');
  expect(state).toContain('检查中');
  expect(state).toContain('completed');
  expect(state + JSON.stringify(work.readTranscript(id))).not.toMatch(/sk-synthetic|QUJD/);
  expect(current().listeners.size).toBe(0);
});

it('同一对话冻结系统提示和工具，按变化追加状态，换厂商沿用历史，崩溃后重建进程', async () => {
  const begin = host.prompt('第一轮');
  const a = await request();
  expect(a.userMessage.text).toContain('<work-state-delta>');
  current().finish(a);
  await begin;
  await host.configure('model', 'b/vision');
  work.skills.prompt = () => '新的提示';
  const secondTurn = host.prompt('第二轮');
  const b = await request(1);
  expect(b.config.apiKey).toBe(second.apiKey);
  expect(JSON.stringify(b.transcript)).toContain('第一轮');
  expect(b.systemPrompt).toBe(a.systemPrompt);
  expect(b.tools).toEqual(a.tools);
  expect(b.userMessage.text).toBe('第二轮');
  current().finish(b);
  await secondTurn;
  current().state('failed');
  expect(log.state.connection.status).toBe('failed');
  work.getPermissionMode = () => 'full_access';
  const thirdTurn = host.prompt('第三轮');
  const c = await request();
  expect(workers).toHaveLength(2);
  expect(c.userMessage.text).toContain('full_access');
  current().finish(c);
  await thirdTurn;
  await host.prompt('/compact');
  expect(JSON.stringify(work.readTranscript(id))).toContain('摘要');
  expect(log.state.usage).toBeUndefined();
});

it('插话计数按消费清零，阻塞澄清优先，已处理请求卡在原回合结束后继续', async () => {
  const running = host.prompt('工作');
  const firstTurn = await request();
  work.hasPendingBlockingClarification = () => true;
  await expect(host.steer?.('继续')).rejects.toThrow('澄清卡');
  expect(current().steerTurn).not.toHaveBeenCalled();
  work.hasPendingBlockingClarification = () => false;
  await host.steer?.('停止配音');
  expect(log.state.queuedSteerCount).toBe(1);
  current().emit({ type: 'steer_drained', turnId: firstTurn.turnId, count: 1 });
  expect(log.state.queuedSteerCount).toBe(0);
  host.replyToUserRequest('请求已处理', []);
  log.createConversation();
  current().finish(firstTurn);
  await running;
  const resumed = await request(1);
  expect(resumed.conversationId).toBe(id);
  expect(resumed.userMessage.text).toContain('请求已处理');
  log.selectConversation(id);
  await host.cancelPrompt();
  await vi.waitFor(() => expect(log.state.prompting).toBe(false));
  expect(log.state.messages.at(-1)?.status).toBe('interrupted');
});

it('视觉关闭时只传降级说明，损坏或版本不一致的记录均不重放', async () => {
  await host.close();
  host = create(null);
  for (const [index, piAiVersion] of ['old', '1.9.0'].entries()) {
    work.saveTranscript({
      conversationId: id,
      piAiVersion,
      updatedAt: new Date().toISOString(),
      entries: [{ broken: true }],
    });
    const pending = host.prompt('图片', {
      attachments: [{ name: '样例', data: 'QUJD', kind: 'image', mimeType: 'image/png' }],
    });
    const turn = await request(index);
    expect(turn.transcript).toEqual([]);
    expect(turn.userMessage.text).toContain(IMAGE_INPUT_NOTICE);
    current().emit({
      type: 'tool_call',
      turnId: turn.turnId,
      callId: 'frame',
      name: 'preview',
      args: { mode: 'frames', frameIndices: [0] },
    });
    await vi.waitFor(() => expect(current().receipts.length).toBe(index + 1));
    expect(JSON.stringify(current().receipts)).toContain(IMAGE_INPUT_NOTICE);
    expect(current().images).toHaveLength(0);
    current().finish(turn);
    await pending;
  }
  expect(JSON.stringify(log.state.messages)).toContain('版本已变化');
  expect(JSON.stringify(log.state.messages)).toContain('记录损坏');
});

it('压缩保存目标、素材、锁和修改卡，保留最近整轮，历史嵌套图片不能落库', () => {
  const messages = [
    userText('科普短片'),
    userText('{"assetId":"asset-1","cardId":"card-1","locked":true}'),
    userText('旧内容'.repeat(4000)),
    userText('最后一轮'),
  ];
  expect(needsCompaction(messages, 10000, 7500)).toBe(true);
  expect(needsCompaction([], 1000000, 140000)).toBe(true);
  const result = compactMessages(messages, 10000);
  expect(result?.summary).toContain('<video-production-summary>');
  for (const word of ['科普短片', 'asset-1', 'card-1', 'locked'])
    expect(result?.summary).toContain(word);
  expect(result?.messages.at(-1)).toEqual(messages.at(-1));
  const entries = snapshot([
    {
      role: 'user',
      timestamp: 0,
      content: [{ type: 'image', data: 'QUJD', mimeType: 'image/png' }],
    },
    {
      role: 'toolResult',
      timestamp: 0,
      toolName: 'preview',
      toolCallId: 'id',
      isError: false,
      content: [{ type: 'image', data: 'QUJD', mimeType: 'image/png' }],
      details: { nested: { type: 'image', source: { data: 'QUJD' } } },
    },
  ]);
  expect(JSON.stringify(entries)).not.toContain('QUJD');
  expect(restoreTranscript(entries)).toHaveLength(2);
  expect(
    AgentTranscriptRecordSchema.safeParse({
      conversationId: id,
      piAiVersion: '1.9.0',
      updatedAt: new Date().toISOString(),
      entries,
    }).success,
  ).toBe(true);
});

it('单轮长工具链压缩时保留最后一次调用及回执，去掉旧批次', () => {
  const assistant = (callId: string) => ({
    role: 'assistant' as const,
    api: 'openai-completions',
    provider: 'custom',
    model: 'text',
    timestamp: 0,
    stopReason: 'toolUse' as const,
    content: [{ type: 'toolCall' as const, id: callId, name: 'read_skill', arguments: {} }],
    usage: {
      input: 0,
      output: 0,
      totalTokens: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  });
  const batch = (id: string) => [
    assistant(id),
    {
      role: 'toolResult' as const,
      toolName: 'read_skill',
      timestamp: 0,
      toolCallId: id,
      isError: false,
      content: [{ type: 'text' as const, text: '大量正文'.repeat(5000) }],
    },
  ];
  const history = [userText('做个短片'), ...batch('old'), ...batch('last')];
  const compressed = compactMessages(history, 8192);
  expect(compressed?.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'toolResult']);
  expect(compressed?.messages.at(-1)).toMatchObject({ toolCallId: 'last' });
  expect(JSON.stringify(compressed)).not.toContain('old');
  expect(JSON.stringify(compressed).length).toBeLessThan(9000);
});

it('未配模型 Key 时构造与预热不崩溃，发送时给清晰中文提示；尾部未送达插话自动顺延下一轮', async () => {
  const unconfigured = new BuiltinDirectorHost(work, { builtinProviders: [] });
  await expect(unconfigured.warmup()).resolves.toBeUndefined();
  expect(log.state.configOptions).toEqual([]);
  await expect(unconfigured.prompt('做个视频')).rejects.toThrow('尚未配置可用的导演模型');
  await unconfigured.close();

  const firstTurn = host.prompt('第一轮');
  const req1 = await request(0);
  current().finish(req1, 'stop', ['顺便把片尾改短两秒']);
  await firstTurn;
  const req2 = await request(1);
  expect(req2.userMessage.text).toContain('顺便把片尾改短两秒');
  current().finish(req2, 'stop');
  await vi.waitFor(() => expect(log.state.prompting).toBe(false));
});
