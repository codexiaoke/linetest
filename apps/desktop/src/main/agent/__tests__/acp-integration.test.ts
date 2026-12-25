import { removeProcessFixture } from '../../__tests__/fixtures/process-directory.js';
import { acceptCardRequest } from '../../__tests__/fixtures/media-fixtures.js';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { VideoToolSchemas, type WorkbenchSnapshot } from '@linetest/contracts';
import { AppConfigStore } from '../../infra/config/config-store.js';
import { WorkbenchHostController } from '../../workbench/workbench-controller.js';
import { StreamChunkCoalescer } from '../session/chunk-coalescer.js';
import {
  buildTestBridgeEntry,
  mcpApproval,
  modeFixture,
  outlineCall,
  writeSyntheticAgent,
} from './acp-test-harness.js';

it('经桌面请求启动真实 ACP 和 MCP，权限自动处理且澄清可恢复，逐卡审阅后回收进程树及套接字', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-acp-')));
  const directory = join(root, 'work');
  const config = new AppConfigStore(join(root, 'config'));
  let host: WorkbenchHostController | undefined;
  try {
    const bridgeEntry = await buildTestBridgeEntry(root);
    const script = writeSyntheticAgent(root);
    config.write({
      ...config.read(),
      preferredAgent: { id: 'synthetic', command: process.execPath, args: [script] },
    });
    const image = {
      mimeType: 'image/png' as const,
      data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSyoAAAAASUVORK5CYII=',
    };
    const inspections: AbortSignal[] = [];
    let active = new WorkbenchHostController({
      config,
      bridgeEntry,
      frames: {
        async inspect(_work, input, signal) {
          if (input.frameIndices[0] === 1) {
            inspections.push(signal);
            await new Promise<void>((_, reject) =>
              signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
            );
          }
          return {
            frames: input.frameIndices.map((frameIndex) => ({ frameIndex, image, issues: [] })),
          };
        },
      },
    });
    host = active;
    const send = (req: unknown) => active.dispatch(req);
    const items = () => active.getSnapshot().session.messages.flatMap((m) => m.items);
    await send({ type: 'create_work', directory, title: '合成工程' });
    let latest: WorkbenchSnapshot | undefined;
    host.subscribe((s) => {
      latest = s;
    });
    let finished = false;
    const prompt = send({
      type: 'send_prompt',
      text: '合成提案',
      selection: {
        frameIndex: 0,
        aspectRatio: '16:9',
        image,
      },
    }).then(() => {
      finished = true;
    });
    // RPC 出错时立刻报告实际原因，避免被等卡超时掩盖。
    await Promise.race([
      prompt,
      vi.waitFor(() => expect(items().some((i) => i.kind === 'clarification')).toBe(true), {
        timeout: 20000,
      }),
    ]);
    expect(items().some((i) => i.kind === 'permission')).toBe(false);
    expect(finished).toBe(false);
    expect(items()).toContainEqual(expect.objectContaining({ kind: 'text', text: '正在提案' }));
    expect(items()).toContainEqual(expect.objectContaining({ kind: 'thought', text: '考虑' }));
    expect(Object.isFrozen(latest?.session.messages)).toBe(true);
    const connection = JSON.parse(readFileSync(join(directory, 'connection.json'), 'utf8')) as {
      pid: number;
      bridge: number;
      socket: string;
      tools: string[];
    };
    expect(connection.tools).toEqual([...Object.keys(VideoToolSchemas), 'search_wikimedia_media']);
    await expect(
      send({ type: 'permission_response', requestId: 'expired', optionId: 'allow' }),
    ).rejects.toThrow('权限请求已失效');
    const form = items().find((i) => i.kind === 'clarification');
    if (!form || form.kind !== 'clarification') throw Error('缺少澄清卡');
    await expect(
      send({
        type: 'clarification_response',
        requestId: form.requestId,
        answers: { size: '无效' },
      }),
    ).rejects.toThrow();
    await send({
      type: 'clarification_response',
      requestId: form.requestId,
      answers: { size: '竖' },
    });
    expect(items().find((i) => i.kind === 'clarification')).toMatchObject({
      status: 'answered',
      selectedLabels: ['竖'],
    });
    await prompt;
    await send({ type: 'set_session_config', id: 'model', value: 'b' });
    expect(host.getSnapshot().session.configOptions[0]?.value).toBe('b');
    const cards = items().flatMap((i) => (i.kind === 'modification' ? [i.card] : []));
    const [timeline, one, two] = cards;
    if (!timeline || !one || !two) throw Error('缺少修改卡');
    expect(cards.map((c) => c.status)).toEqual(['pending', 'pending', 'pending']);
    const before = readFileSync(join(directory, 'linetest.json'), 'utf8');
    await send({ type: 'review_card', action: 'preview', cardId: one.cardId });
    expect(host.getSnapshot().view.status).toBe('preview');
    expect(readFileSync(join(directory, 'linetest.json'), 'utf8')).toBe(before);
    await send({ type: 'review_card', action: 'reject', cardId: two.cardId });
    expect(existsSync(join(directory, 'scenes/.staging/two.tsx'))).toBe(false);
    await send(acceptCardRequest(host, one.cardId));
    expect(existsSync(join(directory, 'scenes/one.tsx'))).toBe(true);
    expect(readFileSync(join(directory, 'linetest.json'), 'utf8')).toContain('scenes/one.tsx');
    const current = host.getSnapshot().view;
    const clipId = current.status === 'base' && current.work.tracks[0]?.clips[0]?.id;
    if (!clipId) throw Error('缺少已转正片段');
    await send({ type: 'command', command: { type: 'lock_clip', clipId } });
    await send({ type: 'send_prompt', text: '取消单次抽帧' });
    await vi.waitFor(() => expect(inspections[0]?.aborted).toBe(true));
    const turn = send({ type: 'send_prompt', text: '停止抽帧回合' });
    await vi.waitFor(() => expect(inspections[1]?.aborted).toBe(false));
    await send({ type: 'cancel_prompt' });
    await turn;
    expect(inspections[1]?.aborted).toBe(true);
    expect(active.getSnapshot().session.prompting).toBe(false);
    expect(
      active.getSnapshot().jobs.filter((job) => job.state.status === 'cancelled'),
    ).toHaveLength(2);
    await send({ type: 'send_prompt', text: '检查工具' });
    expect(
      items().filter((i) => i.kind === 'modification' && i.card.status === 'blocked_by_lock'),
    ).toHaveLength(3);
    expect(
      items().find((i) => i.kind === 'modification' && i.card.cardId === timeline.cardId),
    ).toMatchObject({ card: { status: 'pending' } });
    await send({ type: 'command', command: { type: 'unlock_clip', clipId } });
    const last = send({ type: 'send_prompt', text: '挂起' }).catch(() => {});
    await vi.waitFor(() =>
      expect(items().some((i) => i.kind === 'clarification' && i.status === 'pending')).toBe(true),
    );
    // 从已挂起的旧适配器切换；新适配器采用没有可执行位的 JS 文件，命令文件名可用于识别 Pi。
    const bin = join(root, "pi tools 'local'");
    mkdirSync(bin);
    const fakePi = 'console.log(JSON.stringify(process.argv.slice(2)))';
    if (process.platform === 'win32') {
      writeFileSync(join(bin, 'pi.cjs'), fakePi);
      writeFileSync(join(bin, 'pi.cmd'), '@node "%~dp0pi.cjs" %*');
    } else {
      writeFileSync(join(bin, 'pi'), '#!/usr/bin/env node\n' + fakePi, { mode: 0o700 });
    }
    vi.stubEnv('PATH', bin + delimiter + process.env.PATH);
    vi.stubEnv('PI_CODING_AGENT_DIR', join(root, 'pi-profile'));
    mkdirSync(join(root, 'pi-profile'));
    writeFileSync(
      join(root, 'pi-profile/mcp.json'),
      JSON.stringify({ mcpServers: { other: { command: 'unused' } } }),
    );
    const capture = join(root, 'pi-connection.json');
    vi.stubEnv('LINETEST_TEST_CONNECTION', capture);
    const piScript = join(bin, 'pi-acp.mjs');
    writeFileSync(piScript, readFileSync(script), { mode: 0o600 });
    const preferredAgent = { id: 'local', command: piScript, args: ['--text-only'] };
    await send({ type: 'set_preferred_agent', preferredAgent });
    await last;
    await vi.waitFor(() => {
      expect(() => process.kill(connection.pid, 0)).toThrow();
      expect(() => process.kill(connection.bridge, 0)).toThrow();
    });
    expect(existsSync(connection.socket)).toBe(false);
    expect(host.getSnapshot().preferredAgent).toEqual(preferredAgent);
    expect(config.read().preferredAgent).toEqual(preferredAgent);
    expect(host.getSnapshot().session).toMatchObject({
      connection: { status: 'disconnected' },
      configOptions: [],
    });
    await send({ type: 'send_prompt', text: '读取私有会话作品' });
    expect(host.getSnapshot().session.connection).toMatchObject({
      status: 'ready',
      agentId: preferredAgent.id,
    });
    await send({
      type: 'send_prompt',
      text: '纯文本抽帧',
      selection: { frameIndex: 0, aspectRatio: '16:9', image },
    });
    const readPi = () =>
      JSON.parse(readFileSync(capture, 'utf8')) as {
        pid: number;
        bridge: number;
        pi: {
          cwd: string;
          processCwd: string;
          wrapper: string;
          mode: number;
          directoryMode: number;
          exposure: string;
          args: string[];
          other: object;
        };
      };
    const connected = readPi();
    expect(realpathSync(connected.pi.cwd)).toBe(realpathSync(connected.pi.processCwd));
    expect(realpathSync(connected.pi.cwd)).not.toBe(directory);
    expect(connected.pi).toMatchObject({ exposure: 'direct', other: { enabled: false } });
    expect(connected.pi.args).toEqual([
      '--approve',
      '--no-builtin-tools',
      '--no-extensions',
      '-e',
      'builtin:mcp',
      '--tools',
      connection.tools.map((name) => 'mcp__linetest__' + name).join(','),
      '--mode',
      'rpc',
    ]);
    if (process.platform !== 'win32') {
      expect(connected.pi.mode).toBe(0o700);
      expect(connected.pi.directoryMode).toBe(0o700);
    }
    expect(existsSync(join(directory, '.pi'))).toBe(false);
    // 原作品已有配置时，切换、握手失败与关闭都不能触碰其原始字节。
    mkdirSync(join(directory, '.pi'));
    const original = '{  "mcpServers": { "original": { "command": "unused" } } }\n';
    writeFileSync(join(directory, '.pi/mcp.json'), original);
    await send({
      type: 'set_preferred_agent',
      preferredAgent: { id: 'pi', command: script, args: ['--fail-session'] },
    });
    expect(existsSync(connected.pi.cwd)).toBe(false);
    expect(existsSync(connected.pi.wrapper)).toBe(false);
    await expect(send({ type: 'send_prompt', text: '握手失败' })).rejects.toThrow();
    const failed = readPi();
    expect(failed.pi.cwd).not.toBe(connected.pi.cwd);
    expect(existsSync(failed.pi.cwd)).toBe(false);
    for (const { pid, bridge } of [connected, failed]) {
      await vi.waitFor(() => {
        expect(() => process.kill(pid, 0)).toThrow();
        expect(() => process.kill(bridge, 0)).toThrow();
      });
    }
    await host.close();
    expect(readFileSync(join(directory, '.pi/mcp.json'), 'utf8')).toBe(original);
    active = new WorkbenchHostController({ config, bridgeEntry });
    host = active;
    await send({ type: 'open_work', directory });
    expect(
      items()
        .filter((i) => i.kind === 'modification')
        .map((i) => i.card.status),
    ).toEqual(['pending', 'accepted', 'rejected', 'pending', 'pending', 'pending']);
    expect(items().some((i) => i.kind === 'clarification' && i.status === 'cancelled')).toBe(true);
    await send(acceptCardRequest(host, timeline.cardId));
    const view = host.getSnapshot().view;
    expect(view.status === 'base' && view.work.aspectRatio).toBe('9:16');
  } finally {
    await host?.close();
    vi.unstubAllEnvs();
    await removeProcessFixture(root);
  }
}, 40000);

it('外部 ACP 连续增量合并落库，工具、计划及完成事件前保留全部正文', async () => {
  const f = modeFixture();
  const host = f.start();
  await host.dispatch(f.create);
  const editor = host['current']?.editor;
  if (!editor) throw Error('缺少作品');
  const chunk = vi.spyOn(editor.log, 'chunk');
  const broadcast = vi.fn();
  const unsubscribe = host.subscribe(broadcast);
  const tool = vi.spyOn(editor.log, 'upsertToolCall');
  const finish = vi.spyOn(editor.log, 'finishTurn');
  const deltas = Array.from({ length: 200 }, (_, i) => String(i) + '字');
  const stream = (sessionUpdate: string) =>
    deltas.map((text) => ({ sessionUpdate, content: { type: 'text', text } }));
  const updates = [
    ...stream('agent_thought_chunk'),
    outlineCall,
    ...stream('agent_message_chunk'),
    { sessionUpdate: 'tool_call_update', toolCallId: outlineCall.toolCallId, status: 'completed' },
    { sessionUpdate: 'plan', entries: [{ content: '计划', priority: 'high', status: 'pending' }] },
    ...stream('agent_message_chunk'),
  ];
  await host.dispatch({ type: 'send_prompt', text: '流式 ' + JSON.stringify({ updates }) });
  unsubscribe();
  const id = editor.log.state.activeConversationId;
  if (!id) throw Error('缺少当前对话');
  expect(editor.repo.index.lastMessage(id)).toMatchObject({
    status: 'completed',
    items: [
      { kind: 'thought', text: deltas.join('') },
      { kind: 'tool_call', status: 'completed' },
      { kind: 'text', text: deltas.join('') },
      { kind: 'plan' },
      { kind: 'text', text: deltas.join('') },
    ],
  });
  expect(chunk.mock.calls.length).toBeLessThanOrEqual(30);
  expect(broadcast.mock.calls.length).toBeLessThanOrEqual(30);
  expect(chunk).toHaveBeenCalledBefore(tool);
  const firstText = chunk.mock.calls.findIndex(([kind]) => kind === 'text');
  expect(chunk.mock.invocationCallOrder[firstText]).toBeLessThan(
    tool.mock.invocationCallOrder[1] ?? 0,
  );
  expect(chunk.mock.invocationCallOrder.at(-1)).toBeLessThan(
    finish.mock.invocationCallOrder[0] ?? 0,
  );
});

it('外部 ACP 拒绝时先同步写出文字，再展示系统说明', async () => {
  const f = modeFixture('other');
  const host = f.start();
  await host.dispatch(f.create);
  const result = await mcpApproval(host, f.calls, {
    kind: 'edit',
    rawInput: { path: 'linetest.json' },
    updates: [
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '请' } },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '确认' } },
    ],
  });
  expect(result.card).toBe(false);
  expect(
    host
      .getSnapshot()
      .session.messages.flatMap((m) => m.items)
      .slice(-2),
  ).toMatchObject([
    { kind: 'text', text: '请确认' },
    { kind: 'text', text: expect.stringContaining('linetest.json') },
  ]);
});

it.each(['cancel', 'close', 'fail'])(
  '外部 ACP %s 前同步写出尾段，结算后不再追加',
  async (action) => {
    const f = modeFixture();
    const host = f.start();
    await host.dispatch(f.create);
    const work = host['current'];
    if (!work) throw Error('缺少作品');
    const { editor, acp } = work;
    const deltas = ['开头', '中间', '尾字'];
    const updates = deltas.map((text) => ({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text },
    }));
    // 等协议实际接收最后一段后马上中断，避免用固定等待时间误测到定时刷盘。
    const push = StreamChunkCoalescer.prototype.push;
    const received = new Promise<void>((resolve) => {
      vi.spyOn(StreamChunkCoalescer.prototype, 'push').mockImplementation(function (
        this: StreamChunkCoalescer,
        kind,
        text,
      ) {
        push.call(this, kind, text);
        if (text === '尾字') resolve();
      });
    });
    const stop = action === 'fail' ? 'fail' : 'wait';
    const prompt = host.dispatch({
      type: 'send_prompt',
      text: '流式 ' + JSON.stringify({ updates, stop }),
    });
    if (action === 'fail') {
      await expect(prompt).rejects.toThrow();
    } else {
      await Promise.race([received, prompt]);
      const ending = action === 'close' ? acp.close() : acp.cancelPrompt();
      expect(editor.log.state.messages.at(-1)?.items).toMatchObject([{ text: deltas.join('') }]);
      await Promise.all([prompt, ending]);
    }
    const id = editor.log.state.activeConversationId;
    if (!id) throw Error('缺少当前对话');
    expect(
      editor.repo.index.messages(id).filter((message) => message.role === 'agent'),
    ).toMatchObject([
      {
        status: action === 'fail' ? 'failed' : 'interrupted',
        items: [{ kind: 'text', text: deltas.join('') }],
      },
    ]);
  },
);

it('外接导演的非文本回复按原顺序进入历史，不保存音画载荷或 data 地址', async () => {
  const f = modeFixture();
  const host = f.start();
  await host.dispatch(f.create);
  const marker = 'dGVzdENvbnRlbnQ=';
  const updates = [
    { type: 'text', text: '开头' },
    { type: 'resource_link', name: '样片', uri: 'file:///tmp/shot.mp4' },
    { type: 'resource', resource: { uri: 'file:///notes', text: '近景镜头' } },
    { type: 'image', mimeType: 'image/png', data: marker, uri: 'data:image/png;base64,' + marker },
    { type: 'audio', mimeType: 'audio/wav', data: marker },
    { type: 'resource', resource: { uri: 'file:///story.bin', blob: marker } },
    { type: 'text', text: '结尾' },
  ].map((content) => ({ sessionUpdate: 'agent_message_chunk', content }));
  await host.dispatch({ type: 'send_prompt', text: '流式 ' + JSON.stringify({ updates }) });
  const editor = host['current']?.editor;
  const id = editor?.log.state.activeConversationId;
  if (!editor || !id) throw Error('缺少对话');
  const message = editor.repo.index.lastMessage(id);
  const text = message?.items.flatMap((item) => (item.kind === 'text' ? item.text : [])).join('');
  expect(text).toMatch(/开头.*样片.*shot\.mp4.*近景镜头.*图片.*音频.*story\.bin.*结尾/s);
  expect(JSON.stringify(message)).not.toContain(marker);
});
