import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { RequestPermissionRequest, SessionUpdate } from '@agentclientprotocol/sdk';
import { agentCacheKey } from '@linetest/contracts';
import {
  cachedMode,
  cachedModel,
  commandOptions,
  mcpApproval,
  mcpOptions,
  modeFixture,
  outlineCall,
  outlineInput,
} from './acp-test-harness.js';

it('Codex 新建和恢复会话先设只读，再恢复模型，旧缓存和配置通知都不暴露模式', async () => {
  const f = modeFixture();
  f.store.write({ ...f.store.read(), configs: { [f.key]: [cachedMode, cachedModel] } });
  const first = f.start(true);
  expect(f.store.read().configs[f.key]).toEqual([cachedModel]);
  await first.dispatch(f.create);
  expect(first.getSnapshot().session.configOptions).toEqual([cachedModel]);
  await vi.waitFor(() => expect(first.getSnapshot().session.connection.status).toBe('ready'), {
    timeout: 10000,
  });
  expect(f.calls()).toEqual(['new', 'mode=read-only', 'model=b']);
  expect(first.getSnapshot().agentConfigs[f.key]).toEqual([cachedModel]);
  expect(f.store.read().configs[f.key]).toEqual([cachedModel]);
  await first.close();

  const next = f.start();
  await next.dispatch({ type: 'open_work', directory: f.create.directory });
  await next.dispatch({ type: 'send_prompt', text: '继续' });
  expect(f.calls().slice(3)).toEqual(['load', 'mode=read-only', 'model=b', 'prompt:read-only']);
  await expect(
    next.dispatch({ type: 'set_session_config', id: 'mode', value: 'agent' }),
  ).rejects.toThrow();
  await next.dispatch({ type: 'set_session_config', id: 'model', value: 'a' });
  expect(f.calls().slice(6)).toEqual(['prompt:read-only', 'model=a']);
  expect(next.getSnapshot().session.configOptions).toEqual([{ ...cachedModel, value: 'a' }]);
  expect(f.store.read().configs[f.key]).toEqual([{ ...cachedModel, value: 'a' }]);
});

it('自定义 codex-acp 已只读时不重复设置，回合中自行切换后恢复只读', async () => {
  const f = modeFixture('local', 'codex-acp.mjs', '--readonly', '--slow');
  const host = f.start();
  await host.dispatch(f.create);
  await host.dispatch({ type: 'send_prompt', text: '切模式' });
  await host.dispatch({ type: 'send_prompt', text: '继续' });
  expect(f.calls()).toEqual(['new', 'prompt:read-only', 'mode=read-only', 'prompt:read-only']);
  expect(host.getSnapshot().session.configOptions.map((o) => o.id)).toEqual(['model']);
});

it('重开已有对话时按完整通道键续接，同 ID 不同启动参数必须新建会话', async () => {
  const f = modeFixture('codex', '合成适配器.mjs', '--profile', '配置一');
  const first = f.start();
  await first.dispatch(f.create);
  await first.dispatch({ type: 'create_conversation' });
  await first.dispatch({ type: 'send_prompt', text: '开始' });
  await first.close();

  const open = { type: 'open_work', directory: f.create.directory };
  const second = f.start();
  await second.dispatch(open);
  await second.dispatch({ type: 'send_prompt', text: '继续' });
  expect(f.calls().slice(3)).toEqual(['load', 'mode=read-only', 'prompt:read-only']);
  await second.close();

  f.config.write({
    ...f.config.read(),
    preferredAgent: { ...f.agent, args: ['--test-mode', '--profile', '配置二'] },
  });
  const third = f.start();
  await third.dispatch(open);
  await third.dispatch({ type: 'send_prompt', text: '另一通道' });
  expect(f.calls().slice(6)).toEqual(['new', 'mode=read-only', 'prompt:read-only']);
});

it('Codex 未声明模式时不发送设置请求', async () => {
  const f = modeFixture('codex', 'agent.mjs', '--no-mode');
  const host = f.start();
  await host.dispatch(f.create);
  await host.dispatch({ type: 'send_prompt', text: '继续' });
  expect(f.calls()).toEqual(['new', 'prompt:agent']);
  expect(host.getSnapshot().session.messages.some((m) => m.role === 'system')).toBe(false);
});

it('Codex 设置只读失败时仅记录固定提示，保留可用连接', async () => {
  const f = modeFixture('codex', 'agent.mjs', '--refuse');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const host = f.start();
  await host.dispatch(f.create);
  await host.dispatch({ type: 'send_prompt', text: '继续' });
  expect(host.getSnapshot().session.connection.status).toBe('ready');
  expect(f.calls()).toEqual(['new', 'mode=read-only', 'prompt:agent']);
  const warning = '没能把 Codex 切到只读模式，它可能会直接运行本机命令。';
  expect(warn).toHaveBeenCalledWith(warning);
  expect(host.getSnapshot().session.messages[0]).toMatchObject({
    role: 'system',
    items: [{ kind: 'text', text: warning }],
  });
  expect(JSON.stringify([warn.mock.calls, host.getSnapshot().session])).not.toContain(
    'synthetic-secret',
  );
});

it('旧版缓存和后台探测滤除 Codex 模式，跨通道切换也不能写入模式，其他通道保持原行为', async () => {
  const f = modeFixture('other');
  const codex = { id: 'local', command: join(f.config.configDir, 'codex-acp.mjs'), args: [] };
  const key = agentCacheKey(codex);
  f.config.write({ ...f.config.read(), agentConfigCache: { [key]: [cachedMode] } });
  const host = f.start();
  expect(host.getSnapshot().agentConfigs[key]).toEqual([]);
  await host.dispatch(f.create);
  await host.dispatch({ type: 'refresh_agent_catalog', agent: codex });
  expect(host.getSnapshot().agentConfigs[key]).toEqual([cachedModel]);
  expect(f.store.read().configs[key]).toEqual([cachedModel]);
  await expect(
    host.dispatch({
      type: 'set_session_config',
      agent: codex,
      id: 'mode',
      value: 'agent-full-access',
    }),
  ).rejects.toThrow();
  expect(host.getSnapshot().preferredAgent).toEqual(f.agent);
  await host.dispatch({ type: 'set_agent_permission_mode', mode: 'auto' });
  await host.dispatch({ type: 'send_prompt', text: '执行 touch linetest.json' });
  await host.dispatch({ type: 'set_session_config', id: 'mode', value: 'agent-full-access' });
  expect(f.calls()).toEqual(['new', 'prompt:agent', 'reply:allow', 'mode=agent-full-access']);
  expect(f.store.read().configs[f.key]?.[0]?.id).toBe('mode');
});

it.each(['approval_required', 'auto_accept_edits', 'auto', 'full_access'])(
  'Codex 在 %s 档仍逐次确认命令，明确的清单路径直接拒绝',
  async (mode) => {
    const f = modeFixture();
    const host = f.start();
    await host.dispatch(f.create);
    await host.dispatch({ type: 'set_agent_permission_mode', mode });
    const cards = () =>
      host
        .getSnapshot()
        .session.messages.flatMap((m) => m.items)
        .filter((i) => i.kind === 'permission');
    const pending = host.dispatch({ type: 'send_prompt', text: '执行 touch a.txt' });
    await Promise.race([
      pending,
      vi.waitFor(() => expect(cards()).toHaveLength(1), { timeout: 10000 }),
    ]);
    const card = cards()[0];
    if (!card) throw Error('缺少命令权限卡');
    expect(card.description).toContain('touch a.txt');
    await host.dispatch({
      type: 'permission_response',
      requestId: card.requestId,
      optionId: 'allow',
    });
    await pending;
    expect(f.calls().at(-1)).toBe('reply:allow');
    await host.dispatch({ type: 'send_prompt', text: '执行 touch linetest.json' });
    expect(f.calls().at(-1)).toBe('reply:deny');
    expect(cards()).toHaveLength(1);
  },
);

it.each(['approval_required', 'auto_accept_edits', 'auto', 'full_access'])(
  'Codex 在 %s 档按本轮调用 ID 仅允许一次 Linetest 工具，无单次选项时弹卡',
  async (mode) => {
    const f = modeFixture();
    const host = f.start();
    await host.dispatch(f.create);
    await host.dispatch({ type: 'set_agent_permission_mode', mode });
    expect(await mcpApproval(host, f.calls)).toMatchObject({
      card: false,
      reply: 'reply:allow_once',
    });
    const persistent = mcpOptions.slice(1);
    expect(await mcpApproval(host, f.calls, { options: persistent })).toMatchObject({
      card: true,
      reply: 'reply:cancel',
    });
    // 即使适配器误标类型，两个记忆授权的 ID 也不能被自动选中。
    const mislabeled = persistent.map((o) =>
      o.kind === 'allow_always' ? { ...o, kind: 'allow_once' as const } : o,
    );
    expect(await mcpApproval(host, f.calls, { options: mislabeled })).toMatchObject({
      card: true,
      reply: 'reply:cancel',
    });
  },
);

it.each(['approval_required', 'auto'])(
  'Codex 在 %s 档对其他服务、未知工具、ID 不匹配及跨回合请求保留原审批策略',
  async (mode) => {
    const f = modeFixture();
    const host = f.start();
    await host.dispatch(f.create);
    await host.dispatch({ type: 'set_agent_permission_mode', mode });
    const expected =
      mode === 'auto'
        ? { card: false, reply: 'reply:allow_once' }
        : { card: true, reply: 'reply:cancel' };
    for (const rawInput of [
      { ...outlineInput, server: 'cua_repl' },
      { ...outlineInput, tool: 'unknown' },
      { tool: 'inspect_work' },
    ]) {
      expect(
        await mcpApproval(host, f.calls, { updates: [{ ...outlineCall, rawInput }] }),
      ).toMatchObject(expected);
    }
    expect(await mcpApproval(host, f.calls, { toolCallId: 'exec-other' })).toMatchObject(expected);
    expect(await mcpApproval(host, f.calls, { updates: [] })).toMatchObject(expected);
  },
);

it('Codex 逐项审批档支持更新和请求自带的工具信息，单次选项优先按类型、再按 ID', async () => {
  const f = modeFixture();
  const host = f.start();
  await host.dispatch(f.create);
  const rawInput = { server: 'linetest', tool: 'inspect_work' };
  const updates: SessionUpdate[] = [
    { ...outlineCall, rawInput: {} },
    { sessionUpdate: 'tool_call_update', toolCallId: outlineCall.toolCallId, rawInput },
    { sessionUpdate: 'tool_call_update', toolCallId: outlineCall.toolCallId, status: 'pending' },
  ];
  const options: RequestPermissionRequest['options'] = [
    { kind: 'allow_always', optionId: 'allow_once', name: 'Allow' },
    ...mcpOptions.slice(1),
  ];
  expect(
    await mcpApproval(host, f.calls, {
      updates,
      options: [...options, { kind: 'allow_once', optionId: 'once', name: '允许一次' }],
    }),
  ).toMatchObject({ card: false, reply: 'reply:once' });
  expect(await mcpApproval(host, f.calls, { updates: [], rawInput, options })).toMatchObject({
    card: false,
    reply: 'reply:allow_once',
  });
  expect(
    await mcpApproval(host, f.calls, { rawInput: { ...rawInput, server: 'other' } }),
  ).toMatchObject({
    card: true,
    reply: 'reply:cancel',
  });
});

it('Codex 逐项审批档只放行工具桥实际公开的插件工具', async () => {
  const f = modeFixture();
  f.config.write({
    ...f.config.read(),
    plugins: {
      pexels_stock_media: { enabled: true, settings: { apiKey: 'synthetic' } },
      openai_image_gen: { enabled: true, settings: { apiKey: 'synthetic' } },
    },
  });
  const host = f.start();
  await host.dispatch(f.create);
  const plugin = (tool: string) =>
    mcpApproval(host, f.calls, {
      updates: [],
      rawInput: { server: 'linetest', tool },
    });
  expect(await plugin('search_stock_media')).toMatchObject({
    card: false,
    reply: 'reply:allow_once',
  });
  expect(await plugin('generate_image')).toMatchObject({ card: true, reply: 'reply:cancel' });
  expect(await plugin('search_wikimedia_media')).toMatchObject({
    card: false,
    reply: 'reply:allow_once',
  });
  await host.dispatch({
    type: 'configure_plugin',
    pluginId: 'wikimedia_commons_media',
    enabled: false,
    settings: {},
  });
  expect(await plugin('search_wikimedia_media')).toMatchObject({
    card: true,
    reply: 'reply:cancel',
  });
  await host.dispatch({
    type: 'configure_plugin',
    pluginId: 'pexels_stock_media',
    enabled: false,
    settings: {},
  });
  expect(await plugin('search_stock_media')).toMatchObject({ card: true, reply: 'reply:cancel' });
});

it('Codex 完全访问档不会因调用 ID 与 Linetest 工具一致而放行命令或受保护路径', async () => {
  const f = modeFixture();
  const host = f.start();
  await host.dispatch(f.create);
  await host.dispatch({ type: 'set_agent_permission_mode', mode: 'full_access' });
  const command = (cmd: string) =>
    mcpApproval(host, f.calls, { rawInput: { ...outlineInput, command: cmd } });
  expect(await command('touch a.txt')).toMatchObject({ card: true, reply: 'reply:cancel' });
  expect(await command('touch linetest.json')).toMatchObject({
    card: false,
    reply: 'reply:cancel',
  });
});

it('Codex 本机命令卡只给允许一次与逐次拒绝，命令与标题相同时不重复展示', async () => {
  const f = modeFixture();
  const host = f.start();
  await host.dispatch(f.create);
  const res = await mcpApproval(host, f.calls, {
    updates: [],
    title: 'touch a.txt',
    rawInput: { command: 'touch a.txt' },
    options: commandOptions,
  });
  expect(res).toMatchObject({ card: true, reply: 'reply:cancel' });
  expect(res.shown?.options.map((o) => o.id)).toEqual(['allow_once', 'decline', 'cancel']);
  expect(res.shown?.description).toBe('touch a.txt');
});

it('非 Codex 通道本机命令卡保留智能体给出的全部选项', async () => {
  const f = modeFixture('other');
  const host = f.start();
  await host.dispatch(f.create);
  const res = await mcpApproval(host, f.calls, {
    updates: [],
    title: 'Run command',
    rawInput: { command: 'touch a.txt' },
    options: commandOptions,
  });
  expect(res.shown?.options.map((o) => o.id)).toEqual(commandOptions.map((o) => o.optionId));
  expect(res.shown?.description).toBe('Run command\ntouch a.txt');
});

it('非 Codex 通道在逐项审批档仍为 Linetest 工具弹卡', async () => {
  const f = modeFixture('other');
  const host = f.start();
  await host.dispatch(f.create);
  expect(await mcpApproval(host, f.calls)).toMatchObject({ card: true, reply: 'reply:cancel' });
});

it('权限卡透传调用 ID，优先采用请求类型，缺省时按命令或本轮工具报告补齐', async () => {
  const f = modeFixture('other');
  const host = f.start();
  await host.dispatch(f.create);
  const toolCallId = 'test-tool';
  const command = { toolCallId, updates: [], rawInput: { command: 'echo test' } };
  const first = await mcpApproval(host, f.calls, { ...command, kind: 'fetch' });
  expect(first.shown).toMatchObject({ toolCallId, toolKind: 'fetch' });
  const second = await mcpApproval(host, f.calls, { ...command, kind: null });
  expect(second.shown).toMatchObject({ toolCallId, toolKind: 'execute', description: 'echo test' });
  const third = await mcpApproval(host, f.calls, {
    toolCallId,
    kind: null,
    updates: [{ sessionUpdate: 'tool_call', title: '访问', toolCallId, kind: 'fetch' }],
  });
  expect(third.shown).toMatchObject({ toolCallId, toolKind: 'fetch' });
  const fourth = await mcpApproval(host, f.calls, { toolCallId, kind: null, updates: [] });
  expect(fourth.shown?.toolCallId).toBe(toolCallId);
  expect(fourth.shown).not.toHaveProperty('toolKind');
});
