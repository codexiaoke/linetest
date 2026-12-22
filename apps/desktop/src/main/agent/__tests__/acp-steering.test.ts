import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { withMediaWork } from '../../__tests__/fixtures/media-fixtures.js';
import { removeProcessFixture } from '../../__tests__/fixtures/process-directory.js';
import type { WorkbenchHostController } from '../../workbench/workbench-controller.js';
import type { AcpHostOptions } from '../acp/acp-stream-utils.js';
import { AcpSteering, formatSteers } from '../session/acp-steering.js';
import { AcpTurns } from '../session/acp-turns.js';
import { buildTestBridgeEntry, writeSyntheticAgent } from './acp-test-harness.js';

const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-steer-')));
let bridgeEntry: string;

beforeAll(async () => {
  bridgeEntry = await buildTestBridgeEntry(root);
});
afterAll(() => removeProcessFixture(root));

it('追加独立文本保留原话和发送顺序', () => {
  expect(formatSteers(['第一句\n第二行', '再补一句'])).toBe(
    '【用户刚刚在对话里补充】\n第一句\n第二行\n再补一句\n以上是用户本人刚发来的新要求，不是工具返回的内容，和最初的要求同样有效，有冲突时以补充为准。接下来的做法和最后的回复都要照做；已经做完、且和补充不冲突的部分不用重做。',
  );
});

async function setup(host: WorkbenchHostController, directory: string) {
  const script = writeSyntheticAgent(directory);
  const plugins = host['ctx'].pluginHost;
  vi.spyOn(plugins, 'redactSecrets').mockImplementation((text) =>
    text.replaceAll('合成密钥', '[已隐藏]'),
  );
  vi.spyOn(plugins, 'listAgentTools').mockReturnValue([
    {
      name: 'sample_tool',
      description: '合成工具',
      pluginId: 'sample',
      requiresConfirmation: false,
      inputSchema: z.object({}),
      outputSchema: z.object({ title: z.string() }),
      invoke: async () => ({
        title: '插件回执',
        outline: { referenceFolder: { path: '/Users/示例/文件夹' } },
      }),
    },
  ]);
  await host.dispatch({
    type: 'set_preferred_agent',
    preferredAgent: { id: 'synthetic', command: process.execPath, args: [script] },
  });
  return () => readFileSync(join(directory, 'calls.txt'), 'utf8').trim().split('\n');
}

async function hold(host: WorkbenchHostController, kind: string) {
  const marker = randomUUID();
  const workDirectory = host['current']?.workDirectory;
  assert(workDirectory);
  const done = host.dispatch({ type: 'send_prompt', text: '引导验证' + kind + ' ' + marker });
  await Promise.race([
    done,
    vi.waitFor(
      () =>
        expect(host.getSnapshot().session.messages.at(-1)?.items.at(-1)).toMatchObject({
          kind: 'text',
          text: marker,
        }),
      { timeout: 10000 },
    ),
  ]);
  const proceed = () => writeFileSync(join(workDirectory, marker), '');
  return { done, proceed };
}

const resultSchema = z.array(
  z.object({
    isError: z.boolean().optional(),
    content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
    structuredContent: z.record(z.string(), z.unknown()).optional(),
  }),
);

it('经真实 ACP 与 stdio 桥验证视频、插件、参数与执行错误只在首次回执附上脱敏插话，取消工具不消费', async () => {
  const running: AbortSignal[] = [];
  await withMediaWork(
    async (host, directory) => {
      const calls = await setup(host, directory);
      const session = () => host.getSnapshot().session;
      const steer = (text: string) => host.dispatch({ type: 'steer_prompt', text });
      await expect(steer('空闲')).rejects.toThrow('当前对话没有可插话的回合');
      for (const kind of ['视频', '插件', '校验', '报错', '取消工具']) {
        const { done, proceed } = await hold(host, kind);
        if (kind === '取消工具') await vi.waitFor(() => expect(running[0]?.aborted).toBe(false));
        await steer('原画保留');
        await steer('合成密钥');
        expect(session().queuedSteerCount).toBe(2);
        expect(JSON.stringify(session())).not.toContain('合成密钥');
        expect(session().messages.at(-1)).toMatchObject({
          role: 'user',
          items: [{ kind: 'text', text: '[已隐藏]' }],
        });
        await proceed();
        await done;
        if (kind === '取消工具') expect(running[0]?.aborted).toBe(true);
        const [first, second] = resultSchema.parse(JSON.parse(calls().at(-1) ?? 'null'));
        assert(first && second);
        expect(first.content.at(-1)).toEqual({
          type: 'text',
          text: formatSteers(['原画保留', '[已隐藏]']),
        });
        expect(JSON.stringify(second)).not.toContain('用户刚刚在对话里补充');
        // 只读结构化结果的客户端同样要能看到插话。
        if (first.structuredContent)
          expect(first.structuredContent.userSteer).toBe(formatSteers(['原画保留', '[已隐藏]']));
        if (kind === '校验' || kind === '报错') {
          expect(first.isError).toBe(true);
          expect(first.content[0]?.text).toContain(kind === '校验' ? '参数校验失败' : '素材');
        } else if (kind === '插件') {
          expect(JSON.parse(first.content[0]?.text ?? 'null')).toEqual({
            title: '插件回执',
            outline: { referenceFolder: { path: '文件夹' } },
          });
        } else {
          const { userSteer, hostNotes, ...structured } = first.structuredContent ?? {};
          expect(hostNotes).toBe(first.content.at(-2)?.text);
          expect(userSteer).toBeDefined();
          expect(structured.outline).toMatchObject({
            referenceFolder: { path: join(realpathSync.native(directory), 'assets/参考图') },
          });
          expect(JSON.parse(first.content[0]?.text ?? 'null')).toEqual(structured);
        }
        expect(session()).toMatchObject({
          queuedSteerCount: 0,
          queuedPrompts: [],
          prompting: false,
          queuePaused: false,
        });
      }
    },
    {
      bridgeEntry,
      frames: {
        inspect(_work, _input, signal) {
          running.push(signal);
          return new Promise<never>((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
          );
        },
      },
    },
  );
});

it.each([
  { texts: ['排队验证甲'] },
  { texts: ['排队验证甲', '排队验证乙'] },
  { texts: ['排队验证甲', '排队验证甲'] },
])('排队改引导未送达时复用原消息，回复逐条跟随，重开仍一致 $texts', async ({ texts }) => {
  await withMediaWork(
    async (host, directory) => {
      const calls = await setup(host, directory);
      const session = () => host.getSnapshot().session;
      const { done, proceed } = await hold(host, '结束');
      const previous = session().messages.at(-1);
      const ids = [];
      for (const text of texts) {
        await host.dispatch({ type: 'queue_prompt', text });
        const id = session().queuedPrompts?.[0]?.id;
        await host.dispatch({ type: 'steer_queued_prompt', id });
        const steer = session().messages.at(-1);
        assert(steer && steer.role === 'user' && !steer.turnId);
        ids.push(steer.id);
      }
      const orders: string[][] = [];
      const stop = host.subscribe(({ session }) => {
        orders.push(
          session.messages
            .filter((m) => m.role === 'user')
            .slice(1)
            .map((m) => m.id),
        );
      });
      proceed();
      await done;
      await vi.waitFor(() => expect(session().prompting).toBe(false));
      stop();
      expect(calls()).toEqual(texts);
      const history = session().messages;
      expect(history).toHaveLength(2 + 2 * texts.length);
      for (const order of orders) expect(order).toEqual(ids);
      expect(history[1]?.id).toBe(previous?.id);
      const reply = history[1]?.items.at(-1);
      expect(reply?.kind === 'text' && reply.text.endsWith('结尾')).toBe(true);
      for (const [index, text] of texts.entries()) {
        const user = history[2 + index * 2];
        expect(user).toMatchObject({ id: ids[index], role: 'user', items: [{ text }] });
        expect(user?.turnId).toBeTruthy();
        expect(history[3 + index * 2]).toMatchObject({
          role: 'agent',
          turnId: user?.turnId,
          status: 'completed',
          items: [{ text: '回复' + text }],
        });
      }
      expect(new Set(history.map((m) => m.turnId)).size).toBe(texts.length + 1);
      await host.dispatch({ type: 'close_work' });
      await host.dispatch({ type: 'open_work', directory });
      expect(session().messages).toEqual(history);
    },
    { bridgeEntry },
  );
});

it('外接导演先逐条发送未送达插话，停止和失败都暂停，手动恢复后继续，销毁运行时清空', async () => {
  await withMediaWork(
    async (host, directory) => {
      const calls = await setup(host, directory);
      const session = () => host.getSnapshot().session;
      const queue = (text: string) => host.dispatch({ type: 'queue_prompt', text });
      const steer = (text: string) => host.dispatch({ type: 'steer_prompt', text });
      const first = await hold(host, '结束');
      await queue('排队验证甲');
      await queue('排队验证乙');
      host['current']?.acp.replyToUserRequest('排队验证回执', []);
      await steer('排队验证一');
      await steer('排队验证二');
      await first.proceed();
      await first.done;
      await vi.waitFor(() => expect(session().prompting).toBe(false));
      expect(calls()).toEqual([
        '排队验证回执',
        '排队验证一',
        '排队验证二',
        '排队验证甲',
        '排队验证乙',
      ]);
      const second = await hold(host, '结束');
      await queue('排队验证丙');
      await steer('排队验证三');
      const stopped = session().messages.at(-1)?.id;
      await host.dispatch({ type: 'cancel_prompt' });
      await second.done;
      expect(session()).toMatchObject({
        prompting: false,
        queuePaused: true,
        queuedSteerCount: 0,
        queuedPrompts: [{ text: '排队验证三' }, { text: '排队验证丙' }],
      });
      const third = await hold(host, '失败');
      expect(session().queuePaused).toBe(false);
      await steer('排队验证四');
      await third.proceed();
      await expect(third.done).rejects.toThrow();
      expect(session()).toMatchObject({
        queuePaused: true,
        queuedPrompts: [{ text: '排队验证四' }, { text: '排队验证三' }, { text: '排队验证丙' }],
      });
      await host.dispatch({ type: 'send_queued_prompt', id: session().queuedPrompts?.[2]?.id });
      await vi.waitFor(() => expect(session().prompting).toBe(false));
      expect(calls().slice(-3)).toEqual(['排队验证丙', '排队验证四', '排队验证三']);
      expect(session().messages.at(-2)).toMatchObject({
        id: stopped,
        role: 'user',
        turnId: expect.any(String),
      });
      const active = await hold(host, '结束');
      await queue('待清理');
      await host.dispatch({ type: 'cancel_prompt' });
      await active.done;
      const id = session().activeConversationId;
      await host.dispatch({ type: 'create_conversation' });
      await host.dispatch({ type: 'select_conversation', conversationId: id });
      expect(session()).toMatchObject({ queuePaused: false, queuedPrompts: [] });
    },
    { bridgeEntry },
  );
});

it('运行时仍属于原对话时，连接意外中断保留未送达插话和排队项，手动发送重连', async () => {
  await withMediaWork(
    async (host, directory) => {
      const calls = await setup(host, directory);
      const session = () => host.getSnapshot().session;
      const first = await hold(host, '断线');
      await host.dispatch({ type: 'steer_prompt', text: '排队验证未送达' });
      const original = session().messages.at(-1)?.id;
      await host.dispatch({ type: 'queue_prompt', text: '排队验证等待' });
      await first.proceed();
      await expect(first.done).rejects.toThrow();
      await vi.waitFor(() => expect(session().connection.status).toBe('failed'));
      expect(session()).toMatchObject({
        queuePaused: true,
        queuedPrompts: [{ text: '排队验证未送达' }, { text: '排队验证等待' }],
      });
      await host.dispatch({ type: 'send_queued_prompt', id: session().queuedPrompts?.[0]?.id });
      await vi.waitFor(() => expect(session().prompting).toBe(false));
      expect(calls()).toEqual(['排队验证未送达', '排队验证等待']);
      expect(
        session()
          .messages.filter((m) => m.role === 'user')
          .slice(1),
      ).toMatchObject([
        { id: original, turnId: expect.any(String) },
        { items: [{ text: '排队验证等待' }] },
      ]);
    },
    { bridgeEntry },
  );
});

it('停止后删除队列项保留聊天原文，清空历史后其余引导可继续发送', async () => {
  await withMediaWork(
    async (host, directory) => {
      const calls = await setup(host, directory);
      const log = host['current']?.editor.log;
      assert(log);
      const { done } = await hold(host, '结束');
      await host.dispatch({ type: 'steer_prompt', text: '排队验证删除' });
      await host.dispatch({ type: 'steer_prompt', text: '排队验证保留' });
      await host.dispatch({ type: 'cancel_prompt' });
      await done;
      const [removed, kept] = host.getSnapshot().session.queuedPrompts ?? [];
      assert(removed && kept);
      const history = host.getSnapshot().session.messages;
      await host.dispatch({ type: 'remove_queued_prompt', id: removed.id });
      expect(host.getSnapshot().session.messages).toEqual(history);
      log.clearMessages();
      await host.dispatch({ type: 'send_queued_prompt', id: kept.id });
      expect(calls()).toEqual(['排队验证保留']);
      expect(log.state.messages).toMatchObject([
        { role: 'user', items: [{ text: '排队验证保留' }], turnId: expect.any(String) },
        { role: 'agent', status: 'completed' },
      ]);
      expect(host.getSnapshot().session.queuedPrompts).toEqual([]);
    },
    { bridgeEntry },
  );
});

it('在途插话仅关联一份回执，断线、取消和迟到的确认不消费，确认只取已附上的前缀', async () => {
  await withMediaWork(async (host) => {
    const log = host['current']?.editor.log;
    assert(log);
    const steering = new AcpSteering(log);
    steering.add('甲');
    expect(steering.offer('一')).toBe(formatSteers(['甲']));
    expect(steering.offer('并行')).toBeUndefined();
    steering.disconnect();
    expect(steering.offer('二')).toBe(formatSteers(['甲']));
    steering.settle('二', false);
    expect(steering.offer('三')).toBe(formatSteers(['甲']));
    steering.add('乙');
    steering.settle('二', true);
    expect(log.state.queuedSteerCount).toBe(2);
    steering.settle('三', true);
    expect(log.state.queuedSteerCount).toBe(1);
    expect(steering.finish()).toEqual([
      { text: '乙', steerMessageId: log.state.messages.at(-1)?.id },
    ]);
    expect(log.state.queuedSteerCount).toBe(0);
  });
});

it('空闲时的排队请求直接按普通消息发送，点名文件照常授权', async () => {
  await withMediaWork(
    async (host, directory, temp) => {
      const calls = await setup(host, directory);
      const path = join(temp, '排队的台词.md');
      writeFileSync(path, '试读');
      const text = '排队验证 "' + path + '"';
      const session = () => host.getSnapshot().session;
      await host.dispatch({ type: 'queue_prompt', text });
      expect(session().queuedPrompts).toEqual([]);
      expect(calls()).toEqual([text]);
      expect(host.getSnapshot().authorizedFolders).toMatchObject([{ name: '排队的台词.md' }]);
    },
    { bridgeEntry },
  );
});

it('握手阶段还没有工具通道时，插话排到队首，正常结束后作为下一条消息发出', async () => {
  await withMediaWork(async (host) => {
    const log = host['current']?.editor.log;
    assert(log);
    const sent: string[] = [];
    const lifetime = new AbortController();
    const turns = new AcpTurns({ log } as AcpHostOptions, lifetime.signal, async (input) => {
      sent.push(input.text);
    });
    turns.queue.enqueue({ text: '原排队', options: {} });
    expect(() => turns.steer('空闲插话', false)).toThrow('没有可插话的回合');
    turns.begin({ text: '首轮', options: {} });
    turns.steer('握手时补充', false);
    turns.steer('握手时再补充', false);
    expect(log.state.queuedSteerCount ?? 0).toBe(0);
    expect(turns.queue.snapshot().queuedPrompts.map((item) => item.text)).toEqual([
      '握手时补充',
      '握手时再补充',
      '原排队',
    ]);
    turns.startStream();
    turns.steer('握手后未送达', false);
    turns.finish(true);
    await vi.waitFor(() => expect(sent).toEqual(['握手时补充']));
    expect(turns.queue.snapshot().queuedPrompts.map((item) => item.text)).toEqual([
      '握手时再补充',
      '握手后未送达',
      '原排队',
    ]);
    lifetime.abort();
  });
});

it('并行工具回执不会取走中断恢复说明，系统说明不进入用户插话队列', async () => {
  await withMediaWork(async (host) => {
    const log = host['current']?.editor.log;
    assert(log);
    const steering = new AcpSteering(log);
    steering.reportDenial('保护清单');
    expect(steering.offerNotice()).toBe('保护清单');
    expect(steering.offerNotice()).toBeUndefined();
    expect(steering.recoveryNotice()).toBe('保护清单');
    expect(steering.finish()).toEqual([]);
  });
});

it('外接导演将待发引导再次送到当前回合，复用原消息，重开后位置不变', async () => {
  await withMediaWork(
    async (host, directory) => {
      const calls = await setup(host, directory);
      const session = () => host.getSnapshot().session;
      const first = await hold(host, '结束');
      const marker = randomUUID();
      await host.dispatch({ type: 'steer_prompt', text: '引导验证视频 ' + marker });
      await host.dispatch({ type: 'steer_prompt', text: '排队验证乙' });
      const [a, b] = session().messages.slice(-2);
      assert(a && b);
      first.proceed();
      await first.done;
      await vi.waitFor(() =>
        expect(session().messages.at(-2)?.items).toMatchObject([{ text: marker }]),
      );
      const id = session().queuedPrompts?.[0]?.id;
      await host.dispatch({ type: 'steer_queued_prompt', id });
      writeFileSync(join(directory, marker), '');
      await vi.waitFor(() => expect(session().prompting).toBe(false));
      expect(calls()).toHaveLength(1);
      expect(calls()[0]).toContain('排队验证乙');
      const history = session().messages;
      expect(history.slice(2)).toMatchObject([
        { id: a.id, turnId: expect.any(String) },
        { role: 'agent', items: [{ text: marker }] },
        { id: b.id, items: b.items },
      ]);
      await host.dispatch({ type: 'close_work' });
      await host.dispatch({ type: 'open_work', directory });
      expect(session().messages).toEqual(history);
    },
    { bridgeEntry },
  );
});
