import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { RequestPermissionRequest } from '@agentclientprotocol/sdk';
import { agentCacheKey } from '@linetest/contracts';
import { AppConfigStore } from '../../infra/config/config-store.js';
import { AgentCacheStore } from '../acp/agent-cache-store.js';
import { authenticateAcpIfNeeded, type AcpAuthRequester } from '../acp/agent-catalog-probe.js';
import { decideSubagentPermission } from '../orchestration/subagent-tools.js';
import { WorkbenchHostController } from '../../workbench/workbench-controller.js';
import { buildTestBridgeEntry, writeSyntheticAgent } from './acp-test-harness.js';

it('开启自动预热时打开作品即后台连接并缓存模型配置，重开后秒显并自动恢复上次选择', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-acp-warm-')));
  const directory = join(root, 'work');
  const config = new AppConfigStore(join(root, 'config'));
  let host: WorkbenchHostController | undefined;
  try {
    const bridgeEntry = await buildTestBridgeEntry(root);
    const script = writeSyntheticAgent(root);
    const preferredAgent = { id: 'synthetic', command: process.execPath, args: [script] };
    config.write({ ...config.read(), preferredAgent });

    host = new WorkbenchHostController({ config, bridgeEntry, autoConnectAgent: true });
    await host.dispatch({ type: 'create_work', directory, title: '预热缓存工程' });

    // 无需发送任何消息，后台应自动完成握手并拉取模型选项。
    await vi.waitFor(() => expect(host?.getSnapshot().session.connection.status).toBe('ready'), {
      timeout: 20000,
    });
    expect(host.getSnapshot().session.configOptions[0]?.value).toBe('a');

    // 切换模型后，本机独立目录缓存 agent-cache.json 与快照 agentConfigs 应同步落盘。
    await host.dispatch({ type: 'set_session_config', id: 'model', value: 'b' });
    const cacheKey = agentCacheKey(preferredAgent);
    expect(new AgentCacheStore(config.configDir).read().configs[cacheKey]?.[0]?.value).toBe('b');
    expect(host.getSnapshot().agentConfigs[cacheKey]?.[0]?.value).toBe('b');
    await host.close();

    // 重新启动宿主并打开作品：0ms 从 agent-cache.json 秒显上次选中的 'b'；握手后自动恢复为 'b'；
    // 同时后台静默探测其它本机已装通道并写入本地缓存。
    const secondary = { id: 'pi', command: 'pi-acp', args: [] };
    const probeAgent = vi.fn(async () => [
      {
        kind: 'session_config' as const,
        id: 'model',
        label: 'Model',
        value: 'pi-fast',
        options: [
          { id: 'pi-fast', label: 'Pi Fast' },
          { id: 'pi-pro', label: 'Pi Pro' },
        ],
      },
    ]);
    host = new WorkbenchHostController({
      config,
      bridgeEntry,
      autoConnectAgent: true,
      detectAgents: async () => [preferredAgent, secondary],
      probeAgent,
    });
    await host.dispatch({ type: 'open_work', directory });
    expect(host.getSnapshot().session.configOptions[0]?.value).toBe('b');
    expect(host.getSnapshot().agentConfigs[cacheKey]?.[0]?.value).toBe('b');
    await vi.waitFor(
      () => {
        expect(host?.getSnapshot().session.connection.status).toBe('ready');
        expect(host?.getSnapshot().agentConfigs[agentCacheKey(secondary)]?.[0]?.value).toBe(
          'pi-fast',
        );
      },
      { timeout: 20000 },
    );
    expect(host.getSnapshot().session.configOptions[0]?.value).toBe('b');
    expect(probeAgent).toHaveBeenCalledTimes(1);
    expect(
      new AgentCacheStore(config.configDir).read().configs[agentCacheKey(secondary)]?.[0]?.value,
    ).toBe('pi-fast');

    // cancel_prompt 可中途打断挂起回合而不产生失败态；reset_session 清空消息并重置会话。
    const pendingTurn = host.dispatch({ type: 'send_prompt', text: '挂起' });
    await vi.waitFor(() => expect(host?.getSnapshot().session.prompting).toBe(true), {
      timeout: 10000,
    });
    await host.dispatch({ type: 'cancel_prompt' });
    await pendingTurn;
    expect(host.getSnapshot().session.prompting).toBe(false);
    expect(
      host
        .getSnapshot()
        .session.messages.some((m) =>
          m.items.some((it) => it.kind === 'text' && it.text.includes('已停止本轮生成')),
        ),
    ).toBe(true);

    await host.dispatch({ type: 'reset_session', clearHistory: true });
    expect(host.getSnapshot().session.messages).toEqual([]);

    // 回首页保留运行中的外部 ACP，显式取消后台作品才真正中断回合。
    const leftTurn = host.dispatch({ type: 'send_prompt', text: '挂起' });
    // 等到回合真正开始（用户消息已入库），覆盖 session/prompt 进行中被释放的路径。
    await vi.waitFor(
      () => expect(host?.getSnapshot().session.messages.some((m) => m.role === 'user')).toBe(true),
      { timeout: 10000 },
    );
    await host.dispatch({ type: 'close_work' });
    expect(host.getSnapshot().backgroundWorks).toMatchObject([
      { workDirectory: directory, status: 'running' },
    ]);
    await host.dispatch({ type: 'cancel_background_work', workDirectory: directory });
    expect(host.getSnapshot().backgroundWorks).toEqual([]);
    // 宿主主动释放时回合按中断收尾，发送请求不再以“ACP connection closed”报错到界面。
    await expect(leftTurn).resolves.toBeUndefined();
  } finally {
    await host?.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 40000);

it('屏蔽 session/new 阶段启动横幅（如 pi Skills 列表），并支持多会话新建、切换与删除', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-conv-')));
  const directory = join(root, 'work');
  const script = join(root, 'banner-agent.mjs');
  writeFileSync(
    script,
    `import { Readable, Writable } from 'node:stream';
import { agent, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(import.meta.resolve('@agentclientprotocol/sdk'))};
let conn;
const h = agent()
  .onRequest('initialize', () => ({ protocolVersion: PROTOCOL_VERSION }))
  .onRequest('session/new', () => {
    // 模拟 pi-acp 在 session/new 刚完成时主动下发启动横幅（Skills / Extensions）。
    queueMicrotask(() => {
      void conn.client.notify('session/update', {
        sessionId: 's-banner',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'pi v1.7.0\\n---\\n## Skills\\n- /fake/SKILL.md' },
        },
      });
    });
    return { sessionId: 's-banner', configOptions: [] };
  })
  .onRequest('session/prompt', async ({ params }) => {
    const first = params.prompt[0];
    const reply = first && first.type === 'text' ? '答复:' + first.text : 'ok';
    await conn.client.notify('session/update', {
      sessionId: params.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } },
    });
    return { stopReason: 'end_turn' };
  });
conn = h.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
await conn.closed;
`,
  );
  const config = new AppConfigStore(join(root, 'cfg'));
  config.write({
    ...config.read(),
    preferredAgent: { id: 'synthetic', command: process.execPath, args: [script] },
  });
  // 使用隔离的合成 ACP 服务验证启动消息，不依赖机器是否另装 Pi。
  const bridgeEntry = await buildTestBridgeEntry(root);
  const host = new WorkbenchHostController({ config, bridgeEntry, autoConnectAgent: true });
  try {
    await host.dispatch({ type: 'create_work', directory, title: '多会话测试' });
    await vi.waitFor(() => expect(host.getSnapshot().session.connection.status).toBe('ready'), {
      timeout: 15000,
    });
    // 等待异步微任务发送的启动横幅落地，确认已被彻底屏蔽而非污染对话流。
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(host.getSnapshot().session.messages).toEqual([]);

    // 第一段对话：自动以首句命名并正常接收正式答复（绝不拼接启动横幅）。
    await host.dispatch({ type: 'send_prompt', text: '第一段主题' });
    const firstConvId = host.getSnapshot().session.activeConversationId;
    expect(firstConvId).toBeTruthy();
    expect(host.getSnapshot().session.conversations).toHaveLength(1);
    expect(host.getSnapshot().session.conversations[0]?.title).toBe('第一段主题');
    expect(JSON.stringify(host.getSnapshot().session.messages)).not.toContain('## Skills');
    expect(JSON.stringify(host.getSnapshot().session.messages)).toContain('答复:第一段主题');

    // 新建第二段对话：保留第一段历史，新对话为空白。
    await host.dispatch({ type: 'create_conversation' });
    const secondConvId = host.getSnapshot().session.activeConversationId;
    expect(secondConvId).toBeTruthy();
    expect(secondConvId).not.toBe(firstConvId);
    expect(host.getSnapshot().session.messages).toEqual([]);
    expect(host.getSnapshot().session.conversations).toHaveLength(2);

    await host.dispatch({ type: 'send_prompt', text: '第二段主题' });
    expect(JSON.stringify(host.getSnapshot().session.messages)).toContain('答复:第二段主题');

    // 切回第一段对话，原消息完整保留。
    await host.dispatch({
      type: 'select_conversation',
      conversationId: firstConvId as string,
    });
    expect(host.getSnapshot().session.activeConversationId).toBe(firstConvId);
    expect(JSON.stringify(host.getSnapshot().session.messages)).toContain('答复:第一段主题');
    expect(JSON.stringify(host.getSnapshot().session.messages)).not.toContain('答复:第二段主题');

    // 删除当前第一段对话后自动切回第二段。
    await host.dispatch({
      type: 'delete_conversation',
      conversationId: firstConvId as string,
    });
    expect(host.getSnapshot().session.activeConversationId).toBe(secondConvId);
    expect(host.getSnapshot().session.conversations).toHaveLength(1);
    expect(JSON.stringify(host.getSnapshot().session.messages)).toContain('答复:第二段主题');
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 40000);

it('Antigravity 会话在建会前自动执行 oauth-personal 认证，未登录时给出中文登录指引，其他通道不触发', async () => {
  const request = vi.fn<AcpAuthRequester['agent']['request']>(async () => ({}));
  const connection: AcpAuthRequester = { agent: { request } };
  const callOpts = {
    cancellationSignal: new AbortController().signal,
    stopWaitingOnCancel: true,
  };

  // 非 Antigravity 通道不发送 authenticate 请求。
  await authenticateAcpIfNeeded(
    connection,
    { id: 'codex', file: '/usr/local/bin/codex-acp' },
    { agentInfo: { name: 'Codex ACP' }, authMethods: [{ id: 'oauth-personal' }] },
    callOpts,
  );
  expect(request).not.toHaveBeenCalled();

  // Antigravity 通道优先选用 oauth-personal。
  await authenticateAcpIfNeeded(
    connection,
    { id: 'antigravity', file: '/usr/local/bin/agy' },
    {
      agentInfo: { name: 'Antigravity ACP Server' },
      authMethods: [{ id: 'api-key' }, { id: 'oauth-personal' }],
    },
    callOpts,
  );
  expect(request).toHaveBeenCalledWith('authenticate', { methodId: 'oauth-personal' }, callOpts);

  // 未登录报错被转换成明确的中文操作提示。
  request.mockRejectedValueOnce(new Error('Authentication required'));
  await expect(
    authenticateAcpIfNeeded(
      connection,
      { id: 'custom', file: '/opt/bin/agy' },
      { authMethods: [{ id: 'oauth-personal' }] },
      callOpts,
    ),
  ).rejects.toThrow(/agy login/);
});

it('外部 ACP 子智能体权限门禁仅放行单次 Linetest 只读 MCP，拒绝命令、写入、外源 MCP 与长期授权', () => {
  const options: RequestPermissionRequest['options'] = [
    { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
    { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
  ];
  const makeReq = (
    toolCall: RequestPermissionRequest['toolCall'],
    opts: RequestPermissionRequest['options'] = options,
    sessionId = 'sess-1',
  ): RequestPermissionRequest => ({ sessionId, toolCall, options: opts });

  // Antigravity 结构的只读 inspect_work -> 放行单次授权。
  expect(
    decideSubagentPermission(
      makeReq({
        toolCallId: 'c1',
        kind: 'execute',
        title: 'MCP Tool inspect_work',
        rawInput: { ServerName: 'linetest', ToolName: 'inspect_work', Arguments: {} },
      }),
      'sess-1',
    ),
  ).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });

  // Codex 结构的只读 preview_canvas 及前置 reported 回退 -> 放行单次授权。
  const codexReported: RequestPermissionRequest['toolCall'] = {
    toolCallId: 'c2',
    kind: 'execute',
    title: 'linetest: preview_canvas',
    rawInput: { server: 'linetest', tool: 'preview_canvas', arguments: {} },
  };
  expect(
    decideSubagentPermission(
      makeReq({ toolCallId: 'c2', kind: 'execute' }),
      'sess-1',
      codexReported,
    ),
  ).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });

  // 命名式只读 inspect_media -> 放行；带写入参数 visualNote / importFrom -> 拒绝。
  expect(
    decideSubagentPermission(
      makeReq({
        toolCallId: 'c3',
        kind: 'execute',
        title: 'mcp__linetest__inspect_media',
        rawInput: { assetId: 'a1' },
      }),
      'sess-1',
    ),
  ).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
  expect(
    decideSubagentPermission(
      makeReq({
        toolCallId: 'c4',
        kind: 'execute',
        title: 'MCP Tool inspect_media',
        rawInput: {
          ServerName: 'linetest',
          ToolName: 'inspect_media',
          Arguments: { assetId: 'a1', visualNote: '越权写场记' },
        },
      }),
      'sess-1',
    ),
  ).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } });

  // 写入型工具、非 linetest MCP、本机命令（即便标题伪装）、文件编辑与会话不匹配一律拒绝。
  const deniedCases: Array<RequestPermissionRequest['toolCall']> = [
    {
      toolCallId: 'd1',
      kind: 'execute',
      rawInput: { ServerName: 'linetest', ToolName: 'write_scene', Arguments: {} },
    },
    {
      toolCallId: 'd2',
      kind: 'execute',
      title: 'linetest: inspect_work',
      rawInput: { ServerName: 'other', ToolName: 'inspect_work', Arguments: {} },
    },
    {
      toolCallId: 'd3',
      kind: 'execute',
      title: 'linetest: inspect_work',
      rawInput: { CommandLine: 'ls -la' },
    },
    {
      toolCallId: 'd4',
      kind: 'edit',
      title: 'mcp__linetest__inspect_work',
      rawInput: {},
    },
  ];
  for (const tc of deniedCases) {
    expect(decideSubagentPermission(makeReq(tc), 'sess-1')).toEqual({
      outcome: { outcome: 'selected', optionId: 'deny' },
    });
  }
  expect(
    decideSubagentPermission(
      makeReq(
        {
          toolCallId: 'd5',
          kind: 'execute',
          rawInput: { ServerName: 'linetest', ToolName: 'inspect_work', Arguments: {} },
        },
        [{ optionId: 'allow_always', name: 'Always', kind: 'allow_once' }],
      ),
      'sess-1',
    ),
  ).toEqual({ outcome: { outcome: 'cancelled' } });
  expect(
    decideSubagentPermission(
      makeReq(
        {
          toolCallId: 'd6',
          kind: 'execute',
          rawInput: { ServerName: 'linetest', ToolName: 'inspect_work', Arguments: {} },
        },
        options,
        'other-session',
      ),
      'sess-1',
    ),
  ).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } });
});
