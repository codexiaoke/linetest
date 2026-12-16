import * as React from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { BUILTIN_DIRECTOR, type WorkbenchSnapshot } from '@linetest/contracts';
import * as ui from '../../../shared/ui';
import { fixture } from '../../../shared/testing';
import { ConversationHeader } from '../panel/ConversationHeader';
import { AgentModelPicker } from '../settings/AgentModelPicker';
import { renderDirector } from './agent-panel-harness';

vi.mock('react', { spy: true });
vi.mock('react/jsx-dev-runtime', { spy: true });
afterEach(() => {
  vi.mocked(jsxDEV).mockClear();
  vi.restoreAllMocks();
});
const base = fixture('base');
const summary = {
  id: 'one',
  title: '制作片头',
  updatedAt: '2026-12-15T12:00:00Z',
  messageCount: 2,
};
const snapshot: WorkbenchSnapshot = {
  ...base,
  preferredAgent: BUILTIN_DIRECTOR,
  builtinDisclosureAccepted: true,
  builtinProviders: [
    {
      id: 'a',
      provider: 'deepseek',
      name: '工作',
      enabled: true,
      apiKeyConfigured: true,
      customModels: [],
      enabledModelIds: [],
    },
  ],
  session: {
    ...base.session,
    connection: { status: 'ready', agentId: 'builtin', sessionId: 's' },
    messages: [{ id: 'm', role: 'user', items: [{ kind: 'text', text: '开始制作' }] }],
    activeConversationId: 'one',
    runningConversationId: 'one',
    conversations: [summary, { ...summary, id: 'two', title: '片尾' }],
    prompting: true,
    queuedSteerCount: 2,
    usage: {
      modelId: 'vision-2',
      inputTokens: 40,
      outputTokens: 12,
      cacheReadTokens: 18,
      cacheWriteTokens: 0,
      contextTokens: 70,
      contextWindow: 100,
      contextUsedRatio: 0.7,
    },
  },
};

function submit() {
  const form = vi
    .mocked(jsxDEV)
    .mock.results.map((r) => r.value)
    .find(
      (el): el is React.ReactElement<React.ComponentProps<'form'>> =>
        React.isValidElement(el) && el.type === 'form',
    );
  if (!form?.props.onSubmit) throw Error('缺少输入表单');
  Reflect.apply(form.props.onSubmit, undefined, [{ preventDefault: vi.fn() }]);
}

it('忙碌时只发送文字插话，保留停止和排队提示，同一拍不会重复提交', () => {
  const setDraft = vi.fn(),
    send = vi.fn().mockResolvedValue(true);
  expect(renderDirector(snapshot, send)).toContain(
    '导演正在制作，输入补充要求将在当前步骤结束后送达…',
  );
  vi.mocked(jsxDEV).mockClear();
  vi.mocked(React.useState).mockReturnValueOnce(['  换成暖色  ', setDraft]);
  const html = renderDirector(snapshot, send);

  expect(html).toContain('已有 2 条补充指令排队，将在当前步骤结束后送达');
  expect(html).toContain('>插话</button>');
  expect(html).toContain('停止生成');
  submit();
  submit();
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'steer_prompt', text: '换成暖色' });
  expect(setDraft).toHaveBeenCalledWith('');
});

it('澄清卡挂起期间不发送插话或普通请求，也不清除草稿', () => {
  const setDraft = vi.fn(),
    send = vi.fn();
  vi.mocked(React.useState).mockReturnValueOnce(['补充', setDraft]);
  const html = renderDirector(
    { ...snapshot, session: { ...snapshot.session, messages: base.session.messages } },
    send,
  );
  expect(html).toContain('请直接回答上方的澄清卡');
  expect(html).not.toContain('>插话</button>');
  submit();
  expect(send).not.toHaveBeenCalled();
  expect(setDraft).not.toHaveBeenCalled();
});

it('空闲且有消息时可以压缩，上下文达到七成时提示，真实用量允许超过窗口', () => {
  const buttons = vi.spyOn(ui, 'Button');
  const send = vi.fn().mockResolvedValue(true);
  const { usage } = snapshot.session;
  if (!usage) throw Error();
  const action = () =>
    buttons.mock.calls.find(([p]) => p['aria-label']?.includes('压缩上下文'))?.[0];
  expect(renderDirector(snapshot, send)).toContain('上下文 70%');
  expect(action()?.disabled).toBe(true);
  expect(action()?.title).toMatch(/vision-2[\s\S]*输入 40 · 输出 12 · 缓存读取 18/);
  buttons.mockClear();
  const session = {
    ...snapshot.session,
    prompting: false,
    queuedSteerCount: 0,
    activeConversationId: 'two',
  };
  const html = renderDirector({ ...snapshot, session }, send);
  expect(html).toContain('data-warning="true"');
  expect(html).not.toContain('停止生成');
  const button = action();
  if (!button?.onClick || button.disabled) throw Error('不能压缩');
  Reflect.apply(button.onClick, undefined, []);
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'compact_session' });
  buttons.mockClear();
  const highCapHtml = renderDirector({
    ...snapshot,
    session: { ...session, usage: { ...usage, contextUsedRatio: 0.7, compactAtRatio: 0.95 } },
  });
  expect(highCapHtml).not.toContain('data-warning="true"');
  expect(action()?.title).toContain('自动压缩阈值约 95%');
  buttons.mockClear();
  expect(
    renderDirector({
      ...snapshot,
      session: { ...session, usage: { ...usage, contextUsedRatio: 0.86, compactAtRatio: 0.95 } },
    }),
  ).toContain('data-warning="true"');
  buttons.mockClear();
  expect(
    renderDirector({
      ...snapshot,
      session: { ...session, messages: [], usage: { ...usage, contextUsedRatio: 1.2 } },
    }),
  ).toContain('上下文 120%');
  expect(action()?.disabled).toBe(true);
  expect(renderDirector({ ...snapshot, session: { ...session, usage: undefined } })).not.toContain(
    '压缩上下文',
  );
});

it('内置导演制作中可以新建和切换对话，历史标记运行中会话', () => {
  const send = vi.fn().mockResolvedValue(true);
  const buttons = vi.spyOn(ui, 'Button');
  vi.mocked(React.useState).mockReturnValueOnce([true, vi.fn()]);
  const html = renderToStaticMarkup(
    <ConversationHeader
      fusedHeader={false}
      headerAgentId="builtin"
      headerAgentName="Linetest"
      connectionStatus="ready"
      state="生成中"
      busy
      canReconnect={false}
      hasWork
      session={snapshot.session}
      onReconnect={vi.fn()}
      send={send}
    />,
  );
  expect(html).toMatch(/制作片头.*制作中.*片尾/);
  expect(buttons.mock.calls.find(([p]) => p['aria-label'] === '历史会话')?.[0].disabled).toBe(
    false,
  );
  const create = buttons.mock.calls.find(([p]) => p['aria-label'] === '新对话')?.[0];
  const change = buttons.mock.calls.find(([p]) =>
    renderToStaticMarkup(<>{p.children}</>).includes('片尾'),
  )?.[0];
  if (!change?.onClick || !create?.onClick) throw Error();
  Reflect.apply(change.onClick, undefined, []);
  Reflect.apply(create.onClick, undefined, []);
  expect(send.mock.calls).toEqual([
    [{ type: 'select_conversation', conversationId: 'two' }],
    [{ type: 'create_conversation' }],
  ]);
  buttons.mockClear();
  vi.mocked(React.useState).mockReturnValueOnce([true, vi.fn()]);
  const parallelHtml = renderToStaticMarkup(
    <ConversationHeader
      fusedHeader={false}
      headerAgentId="builtin"
      headerAgentName="Linetest"
      connectionStatus="ready"
      state="生成中"
      busy
      canReconnect={false}
      hasWork
      session={{ ...snapshot.session, runningConversationIds: ['one', 'two'] }}
      onReconnect={vi.fn()}
      send={send}
    />,
  );
  expect(parallelHtml.match(/制作中/gu)).toHaveLength(2);
  expect(buttons.mock.calls.find(([p]) => p['aria-label'] === '删除会话 片尾')?.[0].disabled).toBe(
    true,
  );
});

it('按账号名搜索，切换内置模型只设置当前会话并保留带斜杠的模型 ID', () => {
  const buttons = vi.spyOn(ui, 'Button');
  const send = vi.fn().mockResolvedValue(true);
  vi.mocked(React.useState)
    .mockReturnValueOnce([true, vi.fn()])
    .mockReturnValueOnce(['视频账号', vi.fn()])
    .mockReturnValueOnce(['builtin', vi.fn()]);
  const html = renderToStaticMarkup(
    <AgentModelPicker
      preferred={null}
      activeAgentId="builtin"
      send={send}
      configOptions={[
        {
          kind: 'session_config',
          id: 'model',
          label: '模型',
          value: 'ds/text',
          options: [
            { id: 'ds/text', label: '文字账号 / 文字' },
            { id: 'gw/org/vision', label: '视频账号 / 影像' },
          ],
        },
      ]}
    />,
  );
  expect(html).toContain('视频账号');
  const action = buttons.mock.calls.find(([p]) => p['aria-label'] === '视频账号 / 影像')?.[0];
  expect(buttons.mock.calls.some(([p]) => p['aria-label'] === '文字账号 / 文字')).toBe(false);
  if (!action?.onClick) throw Error();
  Reflect.apply(action.onClick, undefined, []);
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: 'set_session_config',
    id: 'model',
    value: 'gw/org/vision',
  });
});
