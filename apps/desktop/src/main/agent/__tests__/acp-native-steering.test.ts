import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { withMediaWork } from '../../__tests__/fixtures/media-fixtures.js';
import { removeProcessFixture } from '../../__tests__/fixtures/process-directory.js';
import type { WorkbenchHostController } from '../../workbench/workbench-controller.js';
import { buildTestBridgeEntry, writeSyntheticAgent } from './acp-test-harness.js';

const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-native-')));
let bridgeEntry: string;

beforeAll(async () => {
  bridgeEntry = await buildTestBridgeEntry(root);
});
afterAll(() => removeProcessFixture(root));

async function setup(host: WorkbenchHostController, directory: string, ...flags: string[]) {
  const script = writeSyntheticAgent(directory);
  vi.spyOn(host['ctx'].pluginHost, 'redactSecrets').mockImplementation((text) =>
    text.replaceAll('合成密钥', '[已隐藏]'),
  );
  await host.dispatch({
    type: 'set_preferred_agent',
    preferredAgent: {
      id: 'synthetic',
      command: process.execPath,
      args: [script, '--native', ...flags],
    },
  });
  const session = () => host.getSnapshot().session;
  const path = join(directory, 'calls.txt');
  const calls = () => (existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n') : []);
  const requests = () =>
    calls()
      .filter((line) => line.startsWith('steer:'))
      .map((line) => JSON.parse(line.slice(6)));
  const release = (name: string, value = '') => {
    const gate = join(directory, name);
    writeFileSync(gate + '.tmp', value);
    renameSync(gate + '.tmp', gate);
  };
  const begin = (kind = '结束') => {
    const marker = randomUUID();
    const done = host.dispatch({ type: 'send_prompt', text: '引导验证' + kind + ' ' + marker });
    const ready = () =>
      vi.waitFor(
        () => expect(session().messages.at(-1)?.items.at(-1)).toMatchObject({ text: marker }),
        { timeout: 10000 },
      );
    return { marker, done, ready, end: () => release(marker) };
  };
  const steer = (text: string) => host.dispatch({ type: 'steer_prompt', text });
  const ack = (index: number, outcome = 'injected') => release('steer-' + index, outcome);
  return { session, calls, requests, release, begin, steer, ack };
}

const native = (run: Parameters<typeof withMediaWork>[0]) => withMediaWork(run, { bridgeEntry });
const request = (text: string) => ({
  sessionId: 'synthetic-session',
  prompt: [{ type: 'text', text }],
  _meta: { steering: { idleBehavior: 'promptRequired' } },
});

it('原生引导按序发送脱敏原话，立即显示，确认后减计数，旧句续写和新段重开后仍正确', () =>
  native(async (host, directory) => {
    const { session, requests, begin, steer, ack } = await setup(host, directory);
    const turn = begin('原生');
    await turn.ready();
    await host.dispatch({ type: 'queue_prompt', text: '合成密钥' });
    await host.dispatch({ type: 'steer_queued_prompt', id: session().queuedPrompts?.[0]?.id });
    await steer('第二条');
    const ids = session()
      .messages.slice(-2)
      .map((m) => m.id);
    expect(session()).toMatchObject({ queuedSteerCount: 2, queuedPrompts: [] });
    expect(session().messages.slice(-2)).toMatchObject([
      { role: 'user', items: [{ text: '[已隐藏]' }] },
      { role: 'user', items: [{ text: '第二条' }] },
    ]);
    await vi.waitFor(() => expect(requests()).toEqual([request('[已隐藏]')]));
    ack(1);
    await vi.waitFor(() => expect(requests()).toEqual([request('[已隐藏]'), request('第二条')]));
    expect(session().queuedSteerCount).toBe(1);
    ack(2);
    await vi.waitFor(() => expect(session().queuedSteerCount).toBe(0));
    turn.end();
    await turn.done;
    const history = session().messages;
    expect(history).toMatchObject([
      { role: 'user' },
      { role: 'agent', items: [{ text: turn.marker + '结尾' }] },
      { id: ids[0] },
      { id: ids[1] },
      { role: 'agent', items: [{ text: '新回复' }] },
    ]);
    expect(history.filter((m) => m.role === 'user' && m.turnId)).toHaveLength(1);
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    expect(session().messages).toEqual(history);
  }));

it.each(['injected', 'startedNewTurn', 'promptRequired', 'failed', 'error'])(
  '回合先结束，等待在途结果 %s，不另发第二次原生请求，同文按 ID 顺延',
  (outcome) =>
    native(async (host, directory) => {
      const { session, requests, calls, begin, steer, ack } = await setup(host, directory);
      const turn = begin();
      await turn.ready();
      const text = '排队验证同文';
      await steer(text);
      await steer(text);
      const ids = session()
        .messages.slice(-2)
        .map((m) => m.id);
      await vi.waitFor(() => expect(requests()).toEqual([request(text)]));
      turn.end();
      await vi.waitFor(() => expect(calls().at(-1)).toBe('end'));
      await vi.waitFor(() =>
        expect(session().messages[1]?.items[0]).toMatchObject({ text: turn.marker + '结尾' }),
      );
      expect(session().prompting).toBe(true);
      ack(1, outcome);
      await turn.done;
      await vi.waitFor(() => expect(session().prompting).toBe(false));
      const accepted = outcome === 'injected' || outcome === 'startedNewTurn';
      expect(calls().slice(1)).toEqual(accepted ? ['end', text] : ['end', text, text]);
      const users = session()
        .messages.filter((m) => m.role === 'user')
        .slice(1);
      expect(users.map((m) => m.id)).toEqual(ids);
      expect(users.map((m) => Boolean(m.turnId))).toEqual([!accepted, true]);
      const history = session().messages;
      await host.dispatch({ type: 'close_work' });
      await host.dispatch({ type: 'open_work', directory });
      expect(session().messages).toEqual(history);
    }),
);

it('原生通道在途时工具回执不夹带引导，拒收后后续项不越过它', () =>
  native(async (host, directory) => {
    const { session, requests, calls, begin, steer, ack } = await setup(host, directory);
    const turn = begin('视频');
    await turn.ready();
    await steer('排队验证一');
    await vi.waitFor(() => expect(requests()).toHaveLength(1));
    await steer('排队验证二');
    turn.end();
    await vi.waitFor(() => expect(calls()).toHaveLength(2));
    ack(1, 'failed');
    await turn.done;
    await vi.waitFor(() => expect(session().prompting).toBe(false));
    expect(requests()).toEqual([request('排队验证一')]);
    expect(calls()[1]).not.toContain('用户补充');
    expect(calls()[1]).not.toContain('userSteer');
    expect(calls().slice(2)).toEqual(['排队验证一', '排队验证二']);
  }));

it.each(['在途', '已接收', '断线', '切换'])(
  '原生引导%s时中断，不串对话，未见后续回复保留原消息',
  (kind) =>
    native(async (host, directory) => {
      const { session, requests, calls, begin, steer, ack } = await setup(host, directory);
      const turn = begin(kind === '断线' ? '断线' : '结束');
      await turn.ready();
      const text = '排队验证暂停';
      await steer(text);
      const original = session().messages.at(-1)?.id;
      await vi.waitFor(() => expect(requests()).toHaveLength(1));
      if (kind === '切换') {
        const conversationId = session().activeConversationId;
        await host.dispatch({ type: 'create_conversation' });
        await turn.done;
        expect(session().messages).toEqual([]);
        await host.dispatch({ type: 'select_conversation', conversationId });
        expect(session().queuedPrompts).toEqual([]);
        expect(session().messages.filter((m) => m.id === original)).toHaveLength(1);
        return;
      }
      if (kind === '已接收') {
        ack(1);
        await vi.waitFor(() => expect(session().queuedSteerCount).toBe(0));
      }
      if (kind === '断线') {
        turn.end();
        await expect(turn.done).rejects.toThrow();
        await vi.waitFor(() => expect(session().connection.status).toBe('failed'));
      } else {
        await host.dispatch({ type: 'cancel_prompt' });
        await turn.done;
        if (kind === '在途') ack(1);
      }
      expect(session()).toMatchObject({
        prompting: false,
        queuePaused: true,
        queuedSteerCount: 0,
        queuedPrompts: [{ text }],
      });
      await host.dispatch({ type: 'send_queued_prompt', id: session().queuedPrompts?.[0]?.id });
      expect(calls().slice(1)).toEqual([text]);
      expect(session().messages.filter((m) => m.id === original)).toMatchObject([
        { turnId: expect.any(String) },
      ]);
    }),
);

it('握手时补充排到普通消息之前，待答澄清卡不允许原生插话', () =>
  native(async (host, directory) => {
    const { session, begin, steer, release, calls } = await setup(host, directory, '--handshake');
    const turn = begin();
    await vi.waitFor(() => expect(session().prompting).toBe(true));
    await host.dispatch({ type: 'queue_prompt', text: '排队验证普通' });
    await steer('排队验证握手');
    release('connect');
    await turn.ready();
    turn.end();
    await turn.done;
    await vi.waitFor(() => expect(session().prompting).toBe(false));
    expect(calls()).toEqual(['end', '排队验证握手', '排队验证普通']);
    const pending = host.dispatch({ type: 'send_prompt', text: '挂起' });
    await vi.waitFor(() =>
      expect(session().messages.at(-1)?.items.at(-1)?.kind).toBe('clarification'),
    );
    await expect(steer('别回答')).rejects.toThrow('澄清卡');
    await host.dispatch({ type: 'cancel_prompt' });
    await pending;
    expect(calls().some((line) => line.startsWith('steer:'))).toBe(false);
  }));

it.each([
  {
    name: '同一段续写',
    update: {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'old',
      content: { type: 'text', text: '结尾' },
    },
    retained: true,
  },
  {
    name: '新回复',
    update: {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'new',
      content: { type: 'text', text: '明白' },
    },
    retained: false,
  },
  {
    name: '工具开始',
    update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: '查看' },
    retained: false,
  },
  {
    name: '旧工具回包',
    update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' },
    retained: true,
  },
])('接收后出现$name，再取消时只恢复没看到后续生成的部分', ({ update, retained }) =>
  native(async (host, directory) => {
    const { session, begin, steer, ack, release, requests } = await setup(host, directory);
    const turn = begin();
    await turn.ready();
    await steer('排队验证一');
    ack(1);
    await vi.waitFor(() => expect(session().queuedSteerCount).toBe(0));
    release(turn.marker, JSON.stringify([update]));
    await vi.waitFor(() => {
      const items = session()
        .messages.filter((m) => m.role === 'agent')
        .flatMap((m) => m.items);
      if (update.content) {
        expect(items.at(-1)).toMatchObject({ text: retained ? turn.marker + '结尾' : '明白' });
      } else expect(items.at(-1)).toMatchObject({ kind: 'tool_call' });
    });
    await steer('排队验证二');
    await vi.waitFor(() => expect(requests()).toHaveLength(2));
    await host.dispatch({ type: 'cancel_prompt' });
    await turn.done;
    expect(session().queuedPrompts?.map((p) => p.text)).toEqual(
      retained ? ['排队验证一', '排队验证二'] : ['排队验证二'],
    );
  }),
);

it('回合已结束仍有在途请求时，用户停止可立即结算并保留引导', () =>
  native(async (host, directory) => {
    const { session, begin, steer, calls, requests } = await setup(host, directory);
    const turn = begin();
    await turn.ready();
    await steer('排队验证等待');
    await vi.waitFor(() => expect(requests()).toHaveLength(1));
    turn.end();
    await vi.waitFor(() => expect(calls().at(-1)).toBe('end'));
    await host.dispatch({ type: 'cancel_prompt' });
    await turn.done;
    expect(session()).toMatchObject({
      prompting: false,
      queuePaused: true,
      queuedPrompts: [{ text: '排队验证等待' }],
    });
  }));

it.each([true, false])(
  '工具和新回复之间夹着旧 ID 的迟到增量，按原段合并后脱敏，先确认=%s',
  (acceptedFirst) =>
    native(async (host, directory) => {
      const { session, begin, steer, ack, release, requests } = await setup(host, directory);
      const turn = begin();
      await turn.ready();
      await steer('排队验证一');
      await vi.waitFor(() => expect(requests()).toHaveLength(1));
      if (acceptedFirst) {
        ack(1);
        await vi.waitFor(() => expect(session().queuedSteerCount).toBe(0));
      }
      const chunk = (messageId: string, text: string) => ({
        sessionUpdate: 'agent_message_chunk',
        messageId,
        content: { type: 'text', text },
      });
      release(
        turn.marker,
        JSON.stringify([
          chunk('old', '合成'),
          chunk('new', '新'),
          { sessionUpdate: 'tool_call', toolCallId: 't1', title: '查看', status: 'completed' },
          chunk('old', '密钥'),
          chunk('new', '回复'),
        ]),
      );
      await vi.waitFor(() =>
        expect(session().messages.some((m) => m.items.some((i) => i.kind === 'tool_call'))).toBe(
          true,
        ),
      );
      if (!acceptedFirst) ack(1);
      release(turn.marker + '-end');
      await turn.done;
      const history = session().messages;
      expect(history).toMatchObject([
        { role: 'user' },
        { role: 'agent', items: [{ text: turn.marker + '[已隐藏]结尾' }] },
        { role: 'user' },
        { role: 'agent', items: [{ text: '新回复' }, { kind: 'tool_call' }] },
      ]);
      expect(session().prompting).toBe(false);
      await host.dispatch({ type: 'close_work' });
      await host.dispatch({ type: 'open_work', directory });
      expect(session().messages).toEqual(history);
    }),
);

it('新 ID 的首批正文和接收回包连续到达，刷缓存时不拼入旧段', () =>
  native(async (host, directory) => {
    const { session, begin, steer, ack } = await setup(host, directory);
    const turn = begin();
    await turn.ready();
    await steer('插话');
    ack(
      1,
      JSON.stringify({
        sessionUpdate: 'agent_message_chunk',
        messageId: 'reply',
        content: { type: 'text', text: '新内容' },
      }),
    );
    await vi.waitFor(() => expect(session().queuedSteerCount).toBe(0));
    turn.end();
    await turn.done;
    expect(session().messages.slice(1)).toMatchObject([
      { role: 'agent', items: [{ text: turn.marker + '结尾' }] },
      { role: 'user', items: [{ text: '插话' }] },
      { role: 'agent', items: [{ text: '新内容' }] },
    ]);
  }));
