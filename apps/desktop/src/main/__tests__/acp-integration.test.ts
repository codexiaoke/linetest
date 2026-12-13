import { acceptCardRequest } from './media-fixtures.js';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  realpathSync,
  rmSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { it, expect, onTestFinished, vi } from 'vitest';
import type { RequestPermissionRequest, SessionUpdate } from '@agentclientprotocol/sdk';
import { agentCacheKey, VideoToolSchemas, type WorkbenchSnapshot } from '@linetest/contracts';
import { AppConfigStore } from '../config-store.js';
import { AgentCacheStore } from '../agent-cache-store.js';
import { WorkbenchHostController } from '../workbench-controller.js';

// 常规适配器接受 session/new 的清单；合成 Pi 只从私有 cwd 加载 MCP，并实际执行包装器。
const agentScript = String.raw`
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { createInterface } from 'node:readline';
import { agent, ndJsonStream, PROTOCOL_VERSION } from 'ACP_SDK';
let bridge,
  request,
  cwd,
  count = 0;
const sessionId = 'synthetic-session';
const option = {
  id: 'model',
  name: '模型',
  type: 'select',
  options: [
    { value: 'a', name: 'A' },
    { value: 'b', name: 'B' },
  ],
  currentValue: 'a',
};
// 权限用例只握手和记录宿主回包，不启动工具桥子进程，也不实际执行命令。
const testMode = process.argv.includes('--test-mode');
const mode = {
  id: 'mode', name: '模式', type: 'select',
  options: ['read-only', 'agent', 'agent-full-access'].map(value => ({ value, name: value })),
  currentValue: process.argv.includes('--readonly') ? 'read-only' : 'agent',
};
const record = line => writeFileSync(join(cwd, 'calls.txt'), line + '\n', { flag: 'a' });
const notifyOptions = client => client.notify('session/update', {
  sessionId, update: { sessionUpdate: 'config_option_update', configOptions: [mode, option] },
});
const app = agent()
  .onRequest('initialize', ({ params }) => {
    if (!params.clientCapabilities?.fs?.writeTextFile) throw Error('宿主未声明文件代理');
    return {
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: { promptCapabilities: { image: !process.argv.includes('--text-only') }, loadSession: testMode },
    };
  })
  .onRequest('session/new', async ({ params }) => {
    cwd = params.cwd;
    if (testMode) {
      record('new');
      return { sessionId, configOptions: process.argv.includes('--no-mode') ? [option] : [mode, option] };
    }
    const wrapper = process.env.PI_ACP_PI_COMMAND;
    let spec = params.mcpServers[0];
    let env, pi;
    if (wrapper) {
      const config = JSON.parse(readFileSync(join(cwd, '.pi/mcp.json'), 'utf8'));
      spec = config.mcpServers.linetest;
      env = spec.env;
      const args = JSON.parse(execFileSync(wrapper, ['--mode', 'rpc'], {
        encoding: 'utf8', shell: process.platform === 'win32',
      }));
      pi = { args, wrapper, mode: statSync(wrapper).mode & 0o777,
        exposure: spec.exposure, other: config.mcpServers.other, cwd, processCwd: process.cwd(),
        directoryMode: statSync(cwd).mode & 0o777 };
    } else {
      env = Object.fromEntries(spec.env.map((e) => [e.name, e.value]));
    }
    bridge = spawn(spec.command, spec.args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const pending = new Map();
    const lines = createInterface({ input: bridge.stdout });
    lines.on('line', (line) => {
      const message = JSON.parse(line),
        task = pending.get(message.id);
      if (!task) return;
      pending.delete(message.id);
      if (message.error) task.reject(Error(message.error.message));
      else task.resolve(message.result);
    });
    bridge.on('close', () => {
      for (const t of pending.values()) t.reject(Error('桥接进程提前关闭'));
      pending.clear();
    });
    request = (method, params) =>
      new Promise((resolve, reject) => {
        const id = ++count;
        pending.set(id, { resolve, reject });
        bridge.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    await request('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'synthetic', version: '1' },
    });
    bridge.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n',
    );
    const list = await request('tools/list', {});
    const coreNames = ${JSON.stringify(Object.keys(VideoToolSchemas))};
    const coreTools = list.tools.filter((t) => coreNames.includes(t.name));
    const chars = coreTools.reduce(
      (sum, t) => sum + t.name.length + t.description.length + JSON.stringify(t.inputSchema).length, 0,
    );
    if (coreTools.length !== 15 || chars > 15000) throw Error('核心工具清单超出预算：' + chars);
    const old = await request('tools/call', { name: 'inspect_frames', arguments: {} }).catch(String);
    if (!String(old).includes('未知工具')) throw Error('旧工具名未返回未知工具');
    const invalid = await request('tools/call', {
      name: 'inspect_clip', arguments: { clipId: 'a', path: 'scenes/b.ts' },
    });
    if (!invalid.isError || !JSON.stringify(invalid.content).includes('单独传 path'))
      throw Error('缺少中文参数纠错');
    if (list.tools.some((t) => !t.description)) throw Error('缺少视频工具说明');
    if (list.tools.some((t) => t.outputSchema !== undefined))
      throw Error('tools/list 不应展开冗长 outputSchema');
    writeFileSync(
      process.env.LINETEST_TEST_CONNECTION || join(cwd, 'connection.json'),
      JSON.stringify({
        pid: process.pid,
        bridge: bridge.pid,
        socket: env.LINETEST_SOCKET,
        tools: list.tools.map((t) => t.name),
        pi,
      }),
    );
    if (process.argv.includes('--fail-session')) throw Error('合成握手失败');
    return { sessionId, configOptions: [option] };
  })
  .onRequest('session/load', async ({ params, client }) => {
    cwd = params.cwd;
    record('load');
    await notifyOptions(client);
    return { configOptions: [mode, option] };
  })
  .onRequest('session/set_config_option', async ({ params, client }) => {
    if (!testMode) return { configOptions: [{ ...option, currentValue: params.value }] };
    record(params.configId + '=' + params.value);
    if (params.configId === 'mode' && process.argv.includes('--refuse'))
      throw Error('synthetic-secret');
    if (params.configId === 'mode' && process.argv.includes('--slow'))
      await new Promise(resolve => setTimeout(resolve, 100));
    const target = params.configId === 'mode' ? mode : option;
    target.currentValue = params.value;
    // 真实 codex-acp 在请求回包前先发配置通知。
    await notifyOptions(client);
    return { configOptions: [mode, option] };
  })
  .onRequest('session/prompt', async ({ params, client }) => {
    const text = params.prompt[0].text;
    if (testMode) {
      record('prompt:' + mode.currentValue);
      if (text === '切模式') {
        mode.currentValue = 'agent';
        await notifyOptions(client);
      }
      if (text.startsWith('MCP ')) {
        const { updates, toolCall, options } = JSON.parse(text.slice(4));
        for (const update of updates) await client.notify('session/update', { sessionId, update });
        const reply = await client.request('session/request_permission', {
          sessionId, toolCall, options, _meta: { is_mcp_tool_approval: true },
        });
        record('reply:' + reply.outcome.optionId);
      }
      if (text.startsWith('执行 ')) {
        const reply = await client.request('session/request_permission', {
          sessionId,
          toolCall: {
            toolCallId: 'exec-' + ++count, kind: 'execute',
            rawInput: { command: text.slice(3), cwd },
          },
          options: [
            { kind: 'allow_once', name: '允许', optionId: 'allow' },
            { kind: 'reject_once', name: '拒绝', optionId: 'deny' },
          ],
        });
        record('reply:' + reply.outcome.optionId);
      }
      return { stopReason: 'end_turn' };
    }
    if (text === '纯文本抽帧') {
      const result = await request('tools/call', {
        name:'preview', arguments:{mode:'frames',frameIndices:[0],aspectRatio:'16:9'}
      });
      for (const blocks of [params.prompt, result.content]) {
        if (blocks.some(b => b.type === 'image') || !blocks.some(b => b.text.includes('设置 → AI 导演') && b.text.includes('用文字描述界面')))
          throw Error('纯文本通道未正确降级');
      }
      if (result.isError || result.structuredContent.frames[0].frameIndex !== 0) throw Error('抽帧信息丢失');
      return {stopReason:'end_turn'};
    }
    if (text === '读取私有会话作品') {
      const outline = await request('tools/call', { name: 'get_work_outline', arguments: {} });
      if (JSON.parse(outline.content[0].text).title !== '合成工程') throw Error('未连接到当前作品');
      return { stopReason: 'end_turn' };
    }
    if (text === '取消单次抽帧' || text === '停止抽帧回合') {
      const task = request('tools/call', {
        name: 'preview', arguments: { mode: 'frames', frameIndices: [1], aspectRatio: '16:9' },
      });
      const requestId = count;
      if (text === '取消单次抽帧') {
        // 同一连接后发的查询返回时，前一请求已分派给抽帧器。
        await request('tools/call', { name: 'get_work_outline', arguments: {} });
        bridge.stdin.write(JSON.stringify({
          jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId },
        }) + '\n');
        const next = await request('tools/call', { name: 'get_work_outline', arguments: {} });
        if (!next.structuredContent.title) throw Error('取消导致长连接不可用');
        void task.catch(() => {});
      } else {
        await task;
      }
      return { stopReason: 'end_turn' };
    }
    if (text === '检查工具') {
      async function call(name, args) {
        const result = await request('tools/call', { name, arguments: args });
        if (result.isError) throw Error(name + ' ' + JSON.stringify(result.content));
        return result;
      }
      const outline = (await call('get_work_outline', {})).structuredContent;
      const clipId = outline.tracks.find((t) => t.kind === 'main').clips[0].id;
      const clip = (await call('inspect_clip', { clipId })).structuredContent.clip;
      if (!clip.locks.locked) throw Error('片段定稿状态不一致');
      const provenance = (await call('inspect_clip', { clipId, includeProvenance: true })).structuredContent;
      if (provenance.provenance.length) throw Error('意外的出处记录');
      const frames = await call('preview', { mode: 'frames', frameIndices: [0], aspectRatio: '16:9' });
      if (
        frames.content[0]?.type !== 'image' ||
        JSON.stringify(JSON.parse(frames.content.find((b) => b.type === 'text').text)) !==
          JSON.stringify({frames: [{frameIndex: 0, issues: []}]}) ||
        frames.structuredContent.frames[0].frameIndex !== 0 ||
        'image' in frames.structuredContent.frames[0]
      )
        throw Error('抽帧响应无效');
      const take = { clipId, takeId: 'new', label: '备选' };
      const proposals = [
        [
          'propose_scene',
          {
            kind: 'primitive',
            ...take,
            summary: '原语',
            scene: { kind: 'primitive_scene', objects: [], actions: [] },
          },
        ],
        [
          'propose_timeline_edit',
          {
            summary: '音量',
            commands: [{
              type: 'add_effect',
              clipId,
              effect: {
                kind: 'gain',
                id: 'gain',
                gainDb: -2,
                range: { startTick: 0, endTick: 100 },
              },
            }],
          },
        ],
        [
          'propose_narration',
          { mode: 'text', ...take, summary: '旁白', narration: { kind: 'narration', text: '测试', words: [] } },
        ],
      ];
      for (const [name, args] of proposals) {
        const result = await call(name, args);
        if (result.structuredContent.card.status !== 'blocked_by_lock')
          throw Error('应保留受锁阻挡的修改卡');
      }
      return { stopReason: 'end_turn' };
    }
    if (text === '挂起') {
      await client.request('session/request_permission', {
        sessionId,
        toolCall: { toolCallId: 'last', kind: 'execute', title: '等待关闭' },
        options: [{ kind: 'allow_once', name: '同意', optionId: 'yes' }],
      });
      return { stopReason: 'end_turn' };
    }
    if (
      !params.prompt.some((b) => b.type === 'image' && b.mimeType === 'image/png') ||
      !params.prompt.some((b) => b.type === 'text' && b.text.includes('frameIndex'))
    )
      throw Error('缺少多模态选区');
    const update = async (sessionUpdate, text) =>
      client.notify('session/update', {
        sessionId,
        update: { sessionUpdate, content: { type: 'text', text } },
      });
    await update('agent_thought_chunk', '考虑');
    await update('agent_message_chunk', '正在');
    await update('agent_message_chunk', '提案');
    const result = await request('tools/call', {
      name: 'propose_timeline_edit',
      arguments: {
        summary: '改竖屏',
        commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
      },
    });
    if (result.isError || result.structuredContent?.card.status !== 'pending')
      throw Error('未生成待审卡 ' + JSON.stringify(result.content));
    const denied = await client.request('session/request_permission', {
      sessionId,
      toolCall: {
        toolCallId: 'manifest',
        kind: 'edit',
        locations: [{ path: join(cwd, 'linetest.json') }],
      },
      options: [
        { kind: 'allow_once', name: '允许', optionId: 'allow' },
        { kind: 'reject_once', name: '拒绝', optionId: 'deny' },
      ],
    });
    if (denied.outcome.optionId !== 'deny') throw Error('清单写入未拦截');
    await client.request('fs/write_text_file', {
      sessionId,
      path: join(cwd, 'scenes/.staging/one.tsx'),
      content: 'export const frame = 1;',
    });
    const path = join(cwd, 'scenes/.staging/two.tsx');
    const granted = await client.request('session/request_permission', {
      sessionId,
      toolCall: { toolCallId: 'native-scene', kind: 'edit', locations: [{ path }] },
      options: [{ kind: 'allow_once', name: '允许', optionId: 'allow' }],
    });
    if (granted.outcome.optionId !== 'allow') throw Error('新候选未放行');
    writeFileSync(path, 'export const frame=2;');
    await client.notify('session/update', {
      sessionId,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'native-scene',
        status: 'completed',
      },
    });
    const choice = await client.request('session/request_permission', {
      sessionId,
      toolCall: { toolCallId: 'exec', kind: 'execute', title: '运行合成任务' },
      options: [{ kind: 'allow_once', name: '允许一次', optionId: 'allow' }],
    });
    if (choice.outcome.optionId !== 'allow') throw Error('用户选择没有回传');
    const answers = await client.request('elicitation/create', {
      sessionId,
      mode: 'form',
      message: '选择画幅',
      requestedSchema: {
        type: 'object',
        properties: { size: { type: 'string', enum: ['横', '竖'] } },
        required: ['size'],
      },
    });
    if (answers.content?.size !== '竖') throw Error('澄清回答没有回传');
    await update('agent_message_chunk', '已收到回答');
    return { stopReason: 'end_turn' };
  });
app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
`;

it('经桌面请求启动真实 ACP 和 MCP，权限与澄清可恢复，逐卡审阅后回收进程树及套接字', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-acp-')));
  const directory = join(root, 'work'),
    bridgeEntry = join(root, 'bridge', 'bridge.mjs'),
    script = join(root, 'agent.mjs');
  const config = new AppConfigStore(join(root, 'config'));
  let host: WorkbenchHostController | undefined;
  try {
    // 独立打包当前桥入口到临时目录，直跑 Vitest 同样会覆盖真实入口，无需预先生成桌面产物。
    await build({
      configFile: false,
      logLevel: 'error',
      resolve: { conditions: ['development', 'node', 'import'] },
      build: {
        ssr: fileURLToPath(new URL('../../acp-bridge/index.ts', import.meta.url)),
        outDir: join(root, 'bridge'),
        rolldownOptions: {
          output: { entryFileNames: 'bridge.mjs' },
          plugins: [
            {
              name: 'test-package-resolution',
              resolveId(id) {
                if (
                  [
                    '@modelcontextprotocol/server',
                    '@modelcontextprotocol/server/stdio',
                    'zod',
                  ].includes(id)
                )
                  return { id: fileURLToPath(import.meta.resolve(id)), external: true };
              },
            },
          ],
        },
      },
      ssr: { noExternal: true, resolve: { conditions: ['development', 'node', 'import'] } },
    });
    writeFileSync(
      script,
      agentScript.replace('ACP_SDK', import.meta.resolve('@agentclientprotocol/sdk')),
    );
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
      vi.waitFor(() => expect(items().some((i) => i.kind === 'permission')).toBe(true), {
        timeout: 20000,
      }),
    ]);
    const permission = items().find((i) => i.kind === 'permission');
    if (permission?.kind !== 'permission') throw Error('缺少权限卡');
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
    expect(connection.tools).toHaveLength(Object.keys(VideoToolSchemas).length);
    await expect(
      send({ type: 'permission_response', requestId: permission.requestId, optionId: 'invalid' }),
    ).rejects.toThrow();
    await send({ type: 'permission_response', requestId: permission.requestId, optionId: 'allow' });
    await Promise.race([
      prompt,
      vi.waitFor(() => expect(items().some((i) => i.kind === 'clarification')).toBe(true)),
    ]);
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
      expect(items().some((i) => i.kind === 'permission' && i.response.status === 'pending')).toBe(
        true,
      ),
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
      Object.keys(VideoToolSchemas)
        .map((name) => 'mcp__linetest__' + name)
        .join(','),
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
    expect(items().some((i) => i.kind === 'permission' && i.response.status === 'cancelled')).toBe(
      true,
    );
    await send(acceptCardRequest(host, timeline.cardId));
    const view = host.getSnapshot().view;
    expect(view.status === 'base' && view.work.aspectRatio).toBe('9:16');
  } finally {
    await host?.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}, 40000);

it('开启自动预热时打开作品即后台连接并缓存模型配置，重开后秒显并自动恢复上次选择', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-acp-warm-')));
  const directory = join(root, 'work'),
    bridgeEntry = join(root, 'bridge', 'bridge.mjs'),
    script = join(root, 'agent.mjs');
  const config = new AppConfigStore(join(root, 'config'));
  let host: WorkbenchHostController | undefined;
  try {
    await build({
      configFile: false,
      logLevel: 'error',
      resolve: { conditions: ['development', 'node', 'import'] },
      build: {
        ssr: fileURLToPath(new URL('../../acp-bridge/index.ts', import.meta.url)),
        outDir: join(root, 'bridge'),
        rolldownOptions: {
          output: { entryFileNames: 'bridge.mjs' },
          plugins: [
            {
              name: 'test-package-resolution-warm',
              resolveId(id) {
                if (
                  [
                    '@modelcontextprotocol/server',
                    '@modelcontextprotocol/server/stdio',
                    'zod',
                  ].includes(id)
                )
                  return { id: fileURLToPath(import.meta.resolve(id)), external: true };
              },
            },
          ],
        },
      },
      ssr: { noExternal: true, resolve: { conditions: ['development', 'node', 'import'] } },
    });
    writeFileSync(
      script,
      agentScript.replace('ACP_SDK', import.meta.resolve('@agentclientprotocol/sdk')),
    );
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

    // 回合进行中离开作品：发送请求按中断收尾而不报错。
    const leftTurn = host.dispatch({ type: 'send_prompt', text: '挂起' });
    // 等到回合真正开始（用户消息已入库），覆盖 session/prompt 进行中被释放的路径。
    await vi.waitFor(
      () => expect(host?.getSnapshot().session.messages.some((m) => m.role === 'user')).toBe(true),
      { timeout: 10000 },
    );
    await host.dispatch({ type: 'close_work' });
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
    preferredAgent: { id: 'pi', command: process.execPath, args: [script] },
  });
  const host = new WorkbenchHostController({ config, autoConnectAgent: true });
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

function modeFixture(id = 'codex', script = 'agent.mjs', ...flags: string[]) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-acp-mode-')));
  const directory = join(root, 'work');
  const command = join(root, script);
  writeFileSync(
    command,
    agentScript.replace('ACP_SDK', import.meta.resolve('@agentclientprotocol/sdk')),
  );
  const agent = { id, command, args: ['--test-mode', ...flags] };
  const key = agentCacheKey(agent);
  const config = new AppConfigStore(join(root, 'config'));
  const store = new AgentCacheStore(config.configDir);
  config.write({ ...config.read(), preferredAgent: agent });
  vi.stubEnv('CODEX_PATH', process.execPath);
  const hosts: WorkbenchHostController[] = [];
  onTestFinished(async () => {
    for (const host of hosts) await host.close();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });
  const start = (autoConnectAgent = false) => {
    const host = new WorkbenchHostController({
      config,
      autoConnectAgent,
      probeAgent: async () => [cachedMode, cachedModel],
    });
    hosts.push(host);
    return host;
  };
  const create = { type: 'create_work', directory, title: '权限测试' };
  const calls = () => readFileSync(join(directory, 'calls.txt'), 'utf8').trim().split('\n');
  return { start, create, calls, key, config, store, agent };
}

const cachedMode = {
  kind: 'session_config' as const,
  id: 'mode',
  label: '模式',
  value: 'agent-full-access',
  options: [{ id: 'agent-full-access', label: '完全访问' }],
};
const cachedModel = {
  kind: 'session_config' as const,
  id: 'model',
  label: '模型',
  value: 'b',
  options: [
    { id: 'a', label: 'A' },
    { id: 'b', label: 'B' },
  ],
};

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

const outlineInput = { server: 'linetest', tool: 'get_work_outline', arguments: {} };
const outlineCall = {
  sessionUpdate: 'tool_call',
  toolCallId: 'exec-outline',
  title: 'linetest: get_work_outline',
  kind: 'execute',
  rawInput: outlineInput,
} as const;
const mcpOptions: RequestPermissionRequest['options'] = [
  { kind: 'allow_once', optionId: 'allow_once', name: 'Allow' },
  { kind: 'allow_always', optionId: 'allow_session', name: 'Allow for this session' },
  { kind: 'allow_always', optionId: 'allow_always', name: 'Always allow' },
  { kind: 'reject_once', optionId: 'cancel', name: 'Cancel' },
];

/** 最近一次 `mcpApproval` 弹出的权限卡，供核对展示给用户的选项与说明。 */
type PermissionItem = Extract<
  WorkbenchSnapshot['session']['messages'][number]['items'][number],
  { kind: 'permission' }
>;
let lastCard: PermissionItem | undefined;

/** 模拟 Codex 先报告工具、再用同一 ID 无标题申请权限。只要弹卡就取消，区分人工取消和宿主拒绝。 */
async function mcpApproval(
  host: WorkbenchHostController,
  calls: () => string[],
  {
    updates = [outlineCall],
    toolCallId = outlineCall.toolCallId,
    kind = 'execute',
    rawInput,
    options = mcpOptions,
    title,
  }: {
    updates?: SessionUpdate[];
    toolCallId?: string;
    kind?: RequestPermissionRequest['toolCall']['kind'];
    rawInput?: unknown;
    options?: RequestPermissionRequest['options'];
    title?: string;
  } = {},
) {
  const toolCall = { toolCallId, kind: kind ?? undefined, status: 'pending', rawInput, title };
  const text = 'MCP ' + JSON.stringify({ updates, toolCall, options });
  let unsubscribe: (() => void) | undefined;
  let shown: PermissionItem | undefined;
  const card = new Promise<string>((resolve) => {
    unsubscribe = host.subscribe(({ session }) => {
      for (const item of session.messages.flatMap((m) => m.items))
        if (item.kind === 'permission' && item.response.status === 'pending') {
          shown = item;
          resolve(item.requestId);
        }
    });
  });
  try {
    const prompt = host.dispatch({ type: 'send_prompt', text });
    const requestId = await Promise.race([card, prompt]);
    if (requestId)
      await host.dispatch({ type: 'permission_response', requestId, optionId: 'cancel' });
    await prompt;
    lastCard = shown;
    return { card: Boolean(requestId), reply: calls().at(-1) };
  } finally {
    unsubscribe?.();
  }
}

it.each(['approval_required', 'auto_accept_edits', 'auto', 'full_access'])(
  'Codex 在 %s 档按本轮调用 ID 仅允许一次 Linetest 工具，无单次选项时弹卡',
  async (mode) => {
    const f = modeFixture();
    const host = f.start();
    await host.dispatch(f.create);
    await host.dispatch({ type: 'set_agent_permission_mode', mode });
    expect(await mcpApproval(host, f.calls)).toEqual({ card: false, reply: 'reply:allow_once' });
    const persistent = mcpOptions.slice(1);
    expect(await mcpApproval(host, f.calls, { options: persistent })).toEqual({
      card: true,
      reply: 'reply:cancel',
    });
    // 即使适配器误标类型，两个记忆授权的 ID 也不能被自动选中。
    const mislabeled = persistent.map((o) =>
      o.kind === 'allow_always' ? { ...o, kind: 'allow_once' as const } : o,
    );
    expect(await mcpApproval(host, f.calls, { options: mislabeled })).toEqual({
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
      { tool: 'get_work_outline' },
    ])
      expect(await mcpApproval(host, f.calls, { updates: [{ ...outlineCall, rawInput }] })).toEqual(
        expected,
      );
    expect(await mcpApproval(host, f.calls, { toolCallId: 'exec-other' })).toEqual(expected);
    expect(await mcpApproval(host, f.calls, { updates: [] })).toEqual(expected);
  },
);

it('Codex 逐项审批档支持更新和请求自带的工具信息，单次选项优先按类型、再按 ID', async () => {
  const f = modeFixture();
  const host = f.start();
  await host.dispatch(f.create);
  const rawInput = { server: 'linetest', tool: 'read_skill' };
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
  ).toEqual({ card: false, reply: 'reply:once' });
  expect(await mcpApproval(host, f.calls, { updates: [], rawInput, options })).toEqual({
    card: false,
    reply: 'reply:allow_once',
  });
  expect(await mcpApproval(host, f.calls, { rawInput: { ...rawInput, server: 'other' } })).toEqual({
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
  expect(await plugin('search_stock_media')).toEqual({ card: false, reply: 'reply:allow_once' });
  expect(await plugin('generate_image')).toEqual({ card: true, reply: 'reply:cancel' });
  await host.dispatch({
    type: 'configure_plugin',
    pluginId: 'pexels_stock_media',
    enabled: false,
    settings: {},
  });
  expect(await plugin('search_stock_media')).toEqual({ card: true, reply: 'reply:cancel' });
});

it('Codex 完全访问档不会因调用 ID 与 Linetest 工具一致而放行命令或受保护路径', async () => {
  const f = modeFixture();
  const host = f.start();
  await host.dispatch(f.create);
  await host.dispatch({ type: 'set_agent_permission_mode', mode: 'full_access' });
  const command = (command: string) =>
    mcpApproval(host, f.calls, { rawInput: { ...outlineInput, command } });
  expect(await command('touch a.txt')).toEqual({ card: true, reply: 'reply:cancel' });
  expect(await command('touch linetest.json')).toEqual({ card: false, reply: 'reply:cancel' });
});

/** codex-acp 本机命令审批的完整选项：会话级与前缀规则都标为 allow_always。 */
const commandOptions: RequestPermissionRequest['options'] = [
  { kind: 'allow_once', optionId: 'allow_once', name: 'Yes, proceed' },
  {
    kind: 'allow_always',
    optionId: 'allow_for_session',
    name: "Yes, and don't ask again for this command in this session",
  },
  {
    kind: 'allow_always',
    optionId: 'accept_execpolicy_amendment',
    name: "Yes, and don't ask again for commands that start with `touch a.txt`",
  },
  { kind: 'reject_always', optionId: 'apply_network_policy_amendment:0', name: 'Block host' },
  { kind: 'reject_once', optionId: 'decline', name: 'No, continue without running it' },
  { kind: 'reject_once', optionId: 'cancel', name: 'No, and tell Codex what to do differently' },
];

it('Codex 本机命令卡只给允许一次与逐次拒绝，命令与标题相同时不重复展示', async () => {
  const f = modeFixture();
  const host = f.start();
  await host.dispatch(f.create);
  expect(
    await mcpApproval(host, f.calls, {
      updates: [],
      title: 'touch a.txt',
      rawInput: { command: 'touch a.txt' },
      options: commandOptions,
    }),
  ).toEqual({ card: true, reply: 'reply:cancel' });
  expect(lastCard?.options.map((o) => o.id)).toEqual(['allow_once', 'decline', 'cancel']);
  expect(lastCard?.description).toBe('touch a.txt');
});

it('非 Codex 通道本机命令卡保留智能体给出的全部选项', async () => {
  const f = modeFixture('other');
  const host = f.start();
  await host.dispatch(f.create);
  await mcpApproval(host, f.calls, {
    updates: [],
    title: 'Run command',
    rawInput: { command: 'touch a.txt' },
    options: commandOptions,
  });
  expect(lastCard?.options.map((o) => o.id)).toEqual(commandOptions.map((o) => o.optionId));
  expect(lastCard?.description).toBe('Run command\ntouch a.txt');
});

it('非 Codex 通道在逐项审批档仍为 Linetest 工具弹卡', async () => {
  const f = modeFixture('other');
  const host = f.start();
  await host.dispatch(f.create);
  expect(await mcpApproval(host, f.calls)).toEqual({ card: true, reply: 'reply:cancel' });
});

it('权限卡透传调用 ID，优先采用请求类型，缺省时按命令或本轮工具报告补齐', async () => {
  const f = modeFixture('other');
  const host = f.start();
  await host.dispatch(f.create);
  const toolCallId = 'test-tool';
  const command = { toolCallId, updates: [], rawInput: { command: 'echo test' } };
  await mcpApproval(host, f.calls, { ...command, kind: 'fetch' });
  expect(lastCard).toMatchObject({ toolCallId, toolKind: 'fetch' });
  await mcpApproval(host, f.calls, { ...command, kind: null });
  expect(lastCard).toMatchObject({ toolCallId, toolKind: 'execute', description: 'echo test' });
  await mcpApproval(host, f.calls, {
    toolCallId,
    kind: null,
    updates: [{ sessionUpdate: 'tool_call', title: '访问', toolCallId, kind: 'fetch' }],
  });
  expect(lastCard).toMatchObject({ toolCallId, toolKind: 'fetch' });
  await mcpApproval(host, f.calls, { toolCallId, kind: null, updates: [] });
  expect(lastCard?.toolCallId).toBe(toolCallId);
  expect(lastCard).not.toHaveProperty('toolKind');
});
