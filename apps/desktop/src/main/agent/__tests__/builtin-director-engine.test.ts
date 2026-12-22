import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAssistantMessageEventStream, normalizeContext } from '@earendil-works/pi-ai';
import { BuiltinProviderAccountSchema, IMAGE_INPUT_NOTICE } from '@linetest/contracts';
import {
  AgentTranscriptRecordSchema,
  SessionLog,
  WorkRepository,
} from '../../domains/work/index.js';
import { coreDomain } from '../../infra/ports.js';
import { builtInDirectorSkills } from '../session/skills-loader.js';
import type { DirectorWorkPort, DirectorRuntime } from '../runtime/index.js';
import { BuiltinDirectorHost } from '../builtin/engine/index.js';
import {
  compactMessages,
  compactionLimit,
  modelMessages,
  needsCompaction,
  snapshot,
  userText,
  restoreTranscript,
} from '../builtin/worker-context.js';
import { turnStream } from '../builtin/engine/worker-stream.js';
import type { Target } from '../builtin/worker-models.js';
import { compactWithSummary } from '../builtin/worker-summary.js';
import { TestWorker, secret, usage } from './director-worker-fixture.js';
vi.mock('electron', () => ({}));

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
      frames: [
        { frameIndex: 0, timeSec: 0, image: { mimeType: 'image/png', data: 'QUJD' }, issues: [] },
      ],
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
    name: 'preview_canvas',
    args: { atSec: [0 / 30] },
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
  expect(log.state.usage).toMatchObject({
    contextTokens: 12,
    compactAtRatio: 0.85,
    providerId: 'b',
  });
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
      name: 'preview_canvas',
      args: { atSec: [0 / 30] },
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

it('压缩严格按模型窗口上限触发，保护 Prompt Cache 图片与正常近期回执，且不将图片字节落库', async () => {
  const messages = [
    userText('科普短片'),
    userText('{"assetId":"asset-1","cardId":"card-1","locked":true}'),
    userText('旧内容'.repeat(4000)),
    userText('最后一轮'),
  ];
  expect(compactionLimit(10_000)).toBe(8_500);
  expect(compactionLimit(128_000)).toBe(111_616);
  expect(compactionLimit(1_000_000)).toBe(950_000);
  expect(needsCompaction(messages, 10_000, 8_400)).toBe(false);
  expect(needsCompaction(messages, 10_000, 8_500)).toBe(true);
  expect(needsCompaction([], 1_000_000, 320_000)).toBe(false);
  expect(needsCompaction([], 1_000_000, 940_000)).toBe(false);
  expect(needsCompaction([], 1_000_000, 950_000)).toBe(true);
  // 已有厂商上报用量时，以真实用量为准，不被粗糙历史字符估算误触发压缩。
  expect(
    needsCompaction([userText('<div>' + 'a'.repeat(400_000) + '</div>')], 1_000_000, 80_000),
  ).toBe(false);
  const result = compactMessages(messages, 10_000);
  expect(result?.summary).toContain('<video-production-summary>');
  for (const word of ['科普短片', 'asset-1', 'card-1', 'locked'])
    expect(result?.summary).toContain(word);
  expect(result?.messages.at(-1)).toEqual(messages.at(-1));
  // 内存历史保持 append-only（不原地把旧图片改写成文本），维持 Prompt Cache 前缀稳定。
  const imageMessage = {
    role: 'user' as const,
    timestamp: 0,
    content: [{ type: 'image' as const, data: 'QUJD', mimeType: 'image/png' }],
  };
  const withImage = [
    imageMessage,
    {
      role: 'assistant' as const,
      api: 'openai-completions',
      provider: 'custom',
      model: 'text',
      timestamp: 0,
      stopReason: 'stop' as const,
      content: [{ type: 'text' as const, text: '已检视' }],
      usage: {
        input: 0,
        output: 0,
        totalTokens: 0,
        cacheRead: 0,
        cacheWrite: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    },
    userText('下一句'),
  ];
  expect(JSON.stringify(modelMessages(withImage, []))).toContain('QUJD');
  // 落盘快照仍严格剥离全部图片字节。
  const entries = snapshot([
    imageMessage,
    {
      role: 'toolResult',
      timestamp: 0,
      toolName: 'preview_canvas',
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

it('LLM 压缩优先输出结构化交接摘要，截断时安全降级，且不截断正常近期工具回执', async () => {
  const messages = [
    userText('科普短片'),
    userText('{"assetId":"asset-1","cardId":"card-1","locked":true}'),
    userText('旧内容'.repeat(4000)),
    userText('最后一轮'),
  ];
  const mockTarget = (stopReason: 'stop' | 'length', text: string): Target => ({
    model: {
      id: 'text',
      name: 'text',
      api: 'openai-completions',
      provider: 'custom',
      baseUrl: 'https://example.invalid/v1',
      reasoning: false,
      input: ['text'],
      contextWindow: 128_000,
      maxTokens: 32_768,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    },
    api: {
      stream: () => {
        throw new Error('unused');
      },
      streamSimple: () => {
        const stream = createAssistantMessageEventStream();
        stream.push({
          type: 'done',
          reason: stopReason,
          message: {
            role: 'assistant',
            api: 'openai-completions',
            provider: 'custom',
            model: 'text',
            timestamp: 0,
            stopReason,
            content: [{ type: 'text', text }],
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
          },
        });
        return stream;
      },
    },
  });
  const llmCompacted = await compactWithSummary({
    messages,
    contextWindow: 10_000,
    selected: mockTarget('stop', '## 创作目标\n科普短片\n## 下一步\n渲染第 3 幕'),
    apiKey: 'sk-synthetic',
  });
  expect(llmCompacted?.mode).toBe('llm');
  expect(llmCompacted?.summary).toContain('渲染第 3 幕');
  expect(llmCompacted?.summary).toContain('<video-production-summary>');
  const truncatedFallback = await compactWithSummary({
    messages,
    contextWindow: 10_000,
    selected: mockTarget('length', '半截摘要'),
    apiKey: 'sk-synthetic',
  });
  expect(truncatedFallback).toMatchObject({ mode: 'fallback', fallbackReason: 'truncated' });
  expect(truncatedFallback?.summary).not.toContain('半截摘要');
  expect(truncatedFallback?.summary).toContain('card-1');
  // 规则降级摘要必须跳过 inspect_work 手册示例 ID，且按完整实体保留不截破字段名。
  const withSkillExample = compactMessages(
    [
      userText('做视频\n<work-state-delta>{"locks":[]}</work-state-delta>'),
      {
        role: 'toolResult',
        toolName: 'inspect_work',
        toolCallId: 'sk1',
        isError: false,
        timestamp: 0,
        content: [{ type: 'text', text: '示例 {"assetId":"asset-beach","cardId":"fake-card"}' }],
      },
      ...Array.from({ length: 40 }, (_, idx) =>
        userText(`{"cardId":"real-card-${idx}","takeId":"m1-v${idx}"}`),
      ),
      userText('旧记录'.repeat(3000)),
      userText('最后一轮'),
    ],
    10_000,
  );
  expect(withSkillExample?.summary).not.toContain('asset-beach');
  expect(withSkillExample?.summary).not.toContain('fake-card');
  // 完整实体截尾后，「修改卡和片段」行首必须是完整带引号的键值，不得出现被腰斩的 ardId":。
  expect(withSkillExample?.summary).toMatch(/修改卡和片段 "cardId":/u);
  expect(withSkillExample?.summary).toContain('"cardId":"real-card-39"');
  // 1M 窗口压缩时不得截断正常的近期工具回执（例如刚读完的技能规范），避免诱发重复查工具。
  const recentSkillText = '【技能规范】' + '细则说明'.repeat(800);
  const bigWindowCompacted = compactMessages(
    [
      userText('做视频'),
      userText('旧记录'.repeat(60_000)),
      {
        role: 'assistant',
        api: 'openai-completions',
        provider: 'custom',
        model: 'text',
        timestamp: 0,
        stopReason: 'toolUse',
        content: [{ type: 'toolCall', id: 's1', name: 'inspect_work', arguments: {} }],
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      },
      {
        role: 'toolResult',
        toolName: 'inspect_work',
        toolCallId: 's1',
        isError: false,
        timestamp: 0,
        content: [{ type: 'text', text: recentSkillText }],
      },
    ],
    1_000_000,
  );
  expect(JSON.stringify(bigWindowCompacted?.messages.at(-1))).toContain(recentSkillText);
});

it('已向界面输出可见正文后发生断流时不再静默重跑，避免重复文本刷屏', async () => {
  let attempts = 0;
  const events: Array<{ kind: string; delta: string }> = [];
  const selected: Target = {
    model: {
      id: 'text',
      name: 'text',
      api: 'openai-completions',
      provider: 'custom',
      baseUrl: 'https://example.invalid/v1',
      reasoning: false,
      input: ['text'],
      contextWindow: 128_000,
      maxTokens: 32_768,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    },
    api: {
      stream: () => {
        throw new Error('unused');
      },
      streamSimple: () => {
        attempts++;
        const partial = {
          role: 'assistant' as const,
          api: 'openai-completions',
          provider: 'custom',
          model: 'text',
          timestamp: 0,
          stopReason: 'error' as const,
          errorMessage: 'ECONNRESET',
          content: [{ type: 'text' as const, text: '先输出半句' }],
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
        };
        const stream = createAssistantMessageEventStream();
        stream.push({ type: 'text_delta', contentIndex: 0, delta: '先输出半句', partial });
        stream.push({ type: 'error', reason: 'error', error: partial });
        return stream;
      },
    },
  };
  const fn = turnStream(
    {
      provider: 'custom',
      model: 'text',
      baseUrl: 'https://example.invalid/v1',
      apiKey: secret,
      fallbackModelId: 'backup',
    },
    selected,
    (kind, delta) => events.push({ kind, delta }),
  );
  const stream = await fn(selected.model, normalizeContext({ messages: [userText('测试')] }), {});
  const final = await stream.result();
  expect(final.stopReason).toBe('error');
  expect(attempts).toBe(1);
  expect(
    events
      .filter((e) => e.kind === 'text')
      .map((e) => e.delta)
      .join(''),
  ).toBe('先输出半句');
  expect(events.some((e) => e.kind === 'status' && e.delta.includes('已丢弃未完成输出'))).toBe(
    true,
  );
});

it('单轮长工具链压缩时保留最后一次调用及回执，去掉旧批次', () => {
  const assistant = (callId: string) => ({
    role: 'assistant' as const,
    api: 'openai-completions',
    provider: 'custom',
    model: 'text',
    timestamp: 0,
    stopReason: 'toolUse' as const,
    content: [{ type: 'toolCall' as const, id: callId, name: 'inspect_work', arguments: {} }],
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
      toolName: 'inspect_work',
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

it('准备视觉输入时已接受的插话若未能交给 Worker，原轮不被取消并自动顺延', async () => {
  await host.warmup();
  const worker = current();
  const cancel = vi.spyOn(worker, 'cancelTurn');
  const observe = worker.visionAnalyze.bind(worker);
  vi.spyOn(worker, 'visionAnalyze').mockImplementationOnce(async (input) => {
    await host.steer?.('保留片头');
    return observe(input);
  });
  worker.steerTurn.mockRejectedValueOnce(new Error('回合即将结束'));
  const first = host.prompt('看图', {
    attachments: [{ kind: 'image', name: '参考图', mimeType: 'image/png', data: 'QUJD' }],
  });
  const turn = await request();
  expect(cancel).not.toHaveBeenCalled();
  const original = log.state.messages.at(-1);
  worker.finish(turn);
  await first;
  const next = await request(1);
  expect(next.userMessage.text).toContain('保留片头');
  expect(log.state.messages).toHaveLength(2);
  expect(log.state.messages.at(-1)).toMatchObject({ id: original?.id, turnId: next.turnId });
  worker.finish(next);
  await vi.waitFor(() => expect(log.state.prompting).toBe(false));
});
