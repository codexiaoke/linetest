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
    '【用户刚刚补充】\n第一句\n第二行\n再补一句\n请先按这条补充调整接下来的做法；已经做完、且和补充不冲突的部分不用重做。',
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
          items: [{ kind: 'text', text: '[插话] [已隐藏]' }],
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
        expect(JSON.stringify(second)).not.toContain('用户刚刚补充');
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
    expect(steering.finish()).toEqual(['乙']);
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
    expect(log.state.queuedSteerCount ?? 0).toBe(0);
    expect(turns.queue.snapshot().queuedPrompts.map((item) => item.text)).toEqual([
      '握手时补充',
      '原排队',
    ]);
    turns.finish(true);
    await vi.waitFor(() => expect(sent).toEqual(['握手时补充']));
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
