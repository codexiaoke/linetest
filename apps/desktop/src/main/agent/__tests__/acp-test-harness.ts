import { removeProcessFixture } from '../../__tests__/fixtures/process-directory.js';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { onTestFinished, vi } from 'vitest';
import type { RequestPermissionRequest, SessionUpdate } from '@agentclientprotocol/sdk';
import { agentCacheKey, VideoToolSchemas } from '@linetest/contracts';
import { AppConfigStore } from '../../infra/config/config-store.js';
import { AgentCacheStore } from '../acp/agent-cache-store.js';
import { WorkbenchHostController } from '../../workbench/workbench-controller.js';

// 常规适配器接受 session/new 的清单；合成 Pi 只从私有 cwd 加载 MCP，并实际执行包装器。
export const syntheticAgentScript = String.raw`
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { createInterface } from 'node:readline';
import { agent, ndJsonStream, PROTOCOL_VERSION } from 'ACP_SDK';
let bridge, request, cwd, count = 0;
const sessionId = 'synthetic-session';
const option = {
  id: 'model', name: '模型', type: 'select',
  options: ['a', 'b'].map(value => ({ value, name: value.toUpperCase() })),
  currentValue: 'a',
};
// 权限用例只握手和记录宿主回包，不启动工具桥子进程，也不实际执行命令。
const testMode = process.argv.includes('--test-mode');
const native = process.argv.includes('--native');
let steerIndex = 0;
async function gateValue(name) {
  const path = join(cwd, name);
  while (!existsSync(path)) await new Promise(resolve => setTimeout(resolve, 10));
  return readFileSync(path, 'utf8');
}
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
      ...(native && { _meta: { steering: { supported: true } } }),
      agentCapabilities: { promptCapabilities: { image: !process.argv.includes('--text-only') }, loadSession: testMode },
    };
  })
  .onRequest('session/new', async ({ params }) => {
    cwd = params.cwd;
    if (process.argv.includes('--handshake')) await gateValue('connect');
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
    // 外部 ACP 与内置导演共用完整嵌套 JSON Schema，保留子对象字段与枚举值，预算上限同步至 55k 字符。
    if (coreTools.length !== coreNames.length || chars > 55000) throw Error('核心工具清单超出预算：' + chars);
    const old = await request('tools/call', { name: 'inspect_frames', arguments: {} }).catch(String);
    if (!String(old).includes('未知工具')) throw Error('旧工具名未返回未知工具');
    const invalid = await request('tools/call', {
      name: 'inspect_work', arguments: { clipIds: [] },
    });
    if (!invalid.isError || !JSON.stringify(invalid.content).includes('clipIds'))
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
  .onRequest('_session/steering', value => value, async ({params,client}) => {
    record('steer:' + JSON.stringify(params));
    const outcome = await gateValue('steer-' + ++steerIndex);
    if (outcome === 'error') throw Error('合成请求失败');
    if (outcome.startsWith('{')) await client.notify('session/update', {sessionId, update:JSON.parse(outcome)});
    return { outcome: outcome.startsWith('{') ? 'injected' : outcome };
  })
  .onRequest('session/prompt', async ({ params, client }) => {
    const text = params.prompt[0].text;
    const update = (sessionUpdate, text, messageId) => client.notify('session/update', {
      sessionId, update: { sessionUpdate, messageId, content: { type: 'text', text } },
    });
    if (native && JSON.stringify(params.prompt).includes('【用户补充】')) throw Error('原生通道不应附带工具提示');
    if (testMode) {
      record('prompt:' + mode.currentValue);
      if (text === '切模式') {
        mode.currentValue = 'agent';
        await notifyOptions(client);
      }
      if (text.startsWith('流式 ')) {
        const { updates, stop } = JSON.parse(text.slice(3));
        for (const update of updates) {
          await client.notify('session/update', { sessionId, update });
        }
        if (stop === 'fail') throw Error('合成回合失败');
        if (stop === 'wait') await new Promise(() => {});
      }
      if (text === '读凭据') {
        await client.request('fs/read_text_file', {sessionId,path:resolve(cwd,'../config/config.json')})
          .then(() => record('read'), () => record('denied'));
      }
      if (text === '读写普通文件') {
        const path = resolve(cwd, '../outside.txt');
        for (const content of ['甲', '乙']) await client.request('fs/write_text_file', {sessionId,path,content});
        const read = await client.request('fs/read_text_file', {sessionId,path});
        record('read:' + read.content);
      }
      if (text.startsWith('拦截') || text.startsWith('【Linetest 系统说明】')) {
        if (!text.startsWith('拦截')) {
          record(text);
          if (process.argv.includes('--recover')) return {stopReason:'end_turn'};
        }
        const reply = await client.request('session/request_permission', {
          sessionId, toolCall: {toolCallId: 'edit', kind: 'edit', locations:[{path: join(cwd,'linetest.json')}]},
          options: [{kind:'reject_once',optionId:'cancel',name:'Cancel'}],
        });
        record('blocked:' + reply.outcome.optionId);
        if (text === '拦截后等待') await new Promise(() => {});
        return {stopReason:'cancelled'};
      }
      if (text.startsWith('写文件 ')) {
        const { path, content } = JSON.parse(text.slice(4));
        await client.request('fs/write_text_file', { sessionId, path: join(cwd, path), content })
          .then(() => record('written'), () => record('denied'));
      }
      if (text.startsWith('MCP ')) {
        const { updates, toolCall, options } = JSON.parse(Buffer.from(text.slice(4), 'base64url').toString('utf8'));
        for (const update of updates) await client.notify('session/update', { sessionId, update });
        const reply = await client.request('session/request_permission', {
          sessionId, toolCall, options, _meta: { is_mcp_tool_approval: true },
        });
        record('reply:' + (reply.outcome.optionId ?? reply.outcome.outcome));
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
        record('reply:' + (reply.outcome.optionId ?? reply.outcome.outcome));
      }
      return { stopReason: 'end_turn' };
    }
    if (text.startsWith('排队验证')) {
      record(text);
      await update('agent_message_chunk', '回复' + text);
      return { stopReason: 'end_turn' };
    }
    if (text.startsWith('引导验证')) {
      const [task, marker] = text.slice(4).split(' ');
      if (task === '取消工具') {
        void request('tools/call', { name: 'preview_canvas', arguments: { atSec: [0] } }).catch(() => {});
      }
      const requestId = count;
      await update('agent_message_chunk', marker, 'old');
      const operation = await gateValue(marker);
      if (operation.startsWith('[')) {
        for (const update of JSON.parse(operation)) await client.notify('session/update', {sessionId, update});
        await gateValue(marker + '-end');
      }
      if (task === '断线') process.exit(1);
      if (task === '失败') throw Error('合成回合失败');
      if (task === '结束' || task === '原生') {
        await update('agent_message_chunk', '结尾', 'old');
        if (task === '原生') await update('agent_message_chunk', '新回复', 'new');
        if (native) record('end');
        return { stopReason: 'end_turn' };
      }
      if (task === '取消工具') bridge.stdin.write(JSON.stringify({
        jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId },
      }) + '\n');
      const call = (name, args) => request('tools/call', { name, arguments: args });
      const result = task === '插件' ? await call('sample_tool', {}) :
        task === '校验' ? await call('inspect_work', {clipIds: []}) :
        task === '报错' ? await call('inspect_media', {assetId: 'missing'}) :
        await call('inspect_work', {});
      record(JSON.stringify([result, await call('inspect_work', {})]));
      return { stopReason: 'end_turn' };
    }
    if (text === '纯文本抽帧') {
      const result = await request('tools/call', {
        name:'preview_canvas', arguments:{atSec:[0],aspectRatio:'16:9'}
      });
      for (const blocks of [params.prompt, result.content]) {
        if (blocks.some(b => b.type === 'image') || !blocks.some(b => b.text.includes('设置 → AI 导演') && b.text.includes('用文字描述界面')))
          throw Error('纯文本通道未正确降级');
      }
      if (result.isError || result.structuredContent.frames[0].frameIndex !== 0) throw Error('抽帧信息丢失');
      return {stopReason:'end_turn'};
    }
    if (text === '读取私有会话作品') {
      const outline = await request('tools/call', { name: 'inspect_work', arguments: {} });
      if (JSON.parse(outline.content[0].text).outline.title !== '合成工程') throw Error('未连接到当前作品');
      return { stopReason: 'end_turn' };
    }
    if (text === '取消单次抽帧' || text === '停止抽帧回合') {
      const task = request('tools/call', {
        name:'preview_canvas', arguments: {  atSec:[1/30], aspectRatio: '16:9' },
      });
      const requestId = count;
      if (text === '取消单次抽帧') {
        // 同一连接后发的查询返回时，前一请求已分派给抽帧器。
        await request('tools/call', { name: 'inspect_work', arguments: {} });
        bridge.stdin.write(JSON.stringify({
          jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId },
        }) + '\n');
        const next = await request('tools/call', { name: 'inspect_work', arguments: {} });
        if (!next.structuredContent.outline.title) throw Error('取消导致长连接不可用');
        void task.catch(() => {});
      } else {
        await task;
      }
      return { stopReason: 'end_turn' };
    }
    if (text === '检查工具') {
      const rejected = await request('tools/call', {
        name: 'edit_timeline', arguments: { ops: [{ op: 'update_clip', clipId: 'bgm-test', fadeOutSec: 2 }] },
      });
      const message = rejected.content[0].text;
      if (!rejected.isError || !message.includes('ops[0]：update_clip 不支持字段：fadeOutSec。') ||
          !message.includes('底乐淡入淡出请用 {"op":"set_audio","bgm":{"fadeInSec":…,"fadeOutSec":…}}。'))
        throw Error('时间轴字段纠错丢失 ' + message);
      async function call(name, args) {
        const result = await request('tools/call', { name, arguments: args });
        if (result.isError) throw Error(name + ' ' + JSON.stringify(result.content));
        return result;
      }
      const outline = (await call('inspect_work', {})).structuredContent.outline;
      const clipId = outline.tracks.find((t) => t.kind === 'main').clips[0].id;
      const clip = (await call('inspect_work', { clipId })).structuredContent.clips[0].clip;
      if (!clip.locks.locked) throw Error('片段定稿状态不一致');
      const provenance = (await call('inspect_work', { clipId, includeProvenance: true })).structuredContent;
      if (provenance.clips[0].provenance.length) throw Error('意外的出处记录');
      const frames = await call('preview_canvas', {  atSec:[0/30], aspectRatio: '16:9' });
      if (
        frames.content[0]?.type !== 'image' ||
        JSON.stringify(JSON.parse(frames.content.find((b) => b.type === 'text').text)) !==
          JSON.stringify({mode:'frames',aspectRatio:'16:9',frames: [{frameIndex: 0,timeSec:0, issues: []}]}) ||
        frames.structuredContent.frames[0].frameIndex !== 0 ||
        'image' in frames.structuredContent.frames[0]
      )
        throw Error('抽帧响应无效');
const proposals=[
 ['edit_timeline',{ops:[{op:'update_clip',clipId,atSec:1}]}],
        [
          'edit_timeline',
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
['edit_timeline',{ops:[{op:'remove_clip',clipId}]}],
      ];
      for (const [name, args] of proposals) {
        const result = await call(name, args);
        if (result.structuredContent.card.status !== 'blocked_by_lock')
          throw Error('应保留受锁阻挡的修改卡');
      }
      return { stopReason: 'end_turn' };
    }
    if (text === '挂起') {
      await client.request('elicitation/create', {
        sessionId, mode: 'form', message: '等待关闭',
        requestedSchema: {type:'object',properties:{reply:{type:'string'}}},
      });
      return { stopReason: 'end_turn' };
    }
    if (
      !params.prompt.some((b) => b.type === 'image' && b.mimeType === 'image/png') ||
      !params.prompt.some((b) => b.type === 'text' && b.text.includes('frameIndex'))
    )
      throw Error('缺少多模态选区');
    await update('agent_thought_chunk', '考虑');
    await update('agent_message_chunk', '正在');
    await update('agent_message_chunk', '提案');
    // ACP 通知和 MCP 调用走不同管道。先等同一 ACP 流中的权限应答，确认文本已被消费，再发修改。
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
    const result = await request('tools/call', {
      name: 'edit_timeline',
      arguments: {
        summary: '改竖屏',
        commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
      },
    });
    if (!result.structuredContent?.permissionNotice?.includes('linetest.json') ||
        result.structuredContent.userSteer || !result.content.at(-1).text.includes('edit_timeline'))
      throw Error('拒绝原因未通过宿主说明交给导演');
    if (result.isError || result.structuredContent?.card.status !== 'pending')
      throw Error('未生成待审卡 ' + JSON.stringify(result.content));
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
    if (choice.outcome.optionId !== 'allow') throw Error('没有自动放行一次');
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

/** 独立打包当前桥入口到临时目录，直跑 Vitest 同样覆盖真实入口，无需预先生成桌面产物。 */
export async function buildTestBridgeEntry(root: string): Promise<string> {
  const outDir = join(root, 'bridge');
  await build({
    configFile: false,
    logLevel: 'error',
    resolve: { conditions: ['development', 'node', 'import'] },
    build: {
      ssr: fileURLToPath(new URL('../../../acp-bridge/index.ts', import.meta.url)),
      outDir,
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
              ) {
                return { id: fileURLToPath(import.meta.resolve(id)), external: true };
              }
            },
          },
        ],
      },
    },
    ssr: { noExternal: true, resolve: { conditions: ['development', 'node', 'import'] } },
  });
  return join(outDir, 'bridge.mjs');
}

export function writeSyntheticAgent(root: string, fileName = 'agent.mjs'): string {
  const script = join(root, fileName);
  writeFileSync(
    script,
    syntheticAgentScript.replace('ACP_SDK', import.meta.resolve('@agentclientprotocol/sdk')),
  );
  return script;
}

export const cachedMode = {
  kind: 'session_config' as const,
  id: 'mode',
  label: '模式',
  value: 'agent-full-access',
  options: [{ id: 'agent-full-access', label: '完全访问' }],
};

export const cachedModel = {
  kind: 'session_config' as const,
  id: 'model',
  label: '模型',
  value: 'b',
  options: [
    { id: 'a', label: 'A' },
    { id: 'b', label: 'B' },
  ],
};

export function modeFixture(id = 'codex', script = 'agent.mjs', ...flags: string[]) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-acp-mode-')));
  const directory = join(root, 'work');
  const command = writeSyntheticAgent(root, script);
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
    await removeProcessFixture(root);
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

export const outlineInput = { server: 'linetest', tool: 'inspect_work', arguments: {} };

export const outlineCall = {
  sessionUpdate: 'tool_call',
  toolCallId: 'exec-outline',
  title: 'linetest: inspect_work',
  kind: 'execute',
  rawInput: outlineInput,
} as const;

export const mcpOptions: RequestPermissionRequest['options'] = [
  { kind: 'allow_once', optionId: 'allow_once', name: 'Allow' },
  { kind: 'allow_always', optionId: 'allow_session', name: 'Allow for this session' },
  { kind: 'allow_always', optionId: 'allow_always', name: 'Always allow' },
  { kind: 'reject_once', optionId: 'cancel', name: 'Cancel' },
];

/** codex-acp 本机命令审批的完整选项：会话级与前缀规则都标为 allow_always。 */
export const commandOptions: RequestPermissionRequest['options'] = [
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

export interface McpApprovalOptions {
  updates?: SessionUpdate[];
  toolCallId?: string;
  kind?: RequestPermissionRequest['toolCall']['kind'];
  rawInput?: unknown;
  options?: RequestPermissionRequest['options'];
  title?: string;
}

/** 模拟 Codex 先报告工具、再用同一 ID 无标题申请权限。订阅快照捕获短暂出现的权限卡。 */
export async function mcpApproval(
  host: WorkbenchHostController,
  calls: () => string[],
  {
    updates = [outlineCall],
    toolCallId = outlineCall.toolCallId,
    kind = 'execute',
    rawInput,
    options = mcpOptions,
    title,
  }: McpApprovalOptions = {},
) {
  const toolCall = { toolCallId, kind: kind ?? undefined, status: 'pending', rawInput, title };
  // 原始命令作为模拟工具输入传递，避免用户消息中的路径识别触及复现材料指向的真实作品。
  const text =
    'MCP ' + Buffer.from(JSON.stringify({ updates, toolCall, options })).toString('base64url');
  let card = false;
  const unsubscribe = host.subscribe(({ session }) => {
    card ||= session.messages.some((m) => m.items.some((item) => item.kind === 'permission'));
  });
  try {
    await host.dispatch({ type: 'send_prompt', text });
    return { card, reply: calls().at(-1) };
  } finally {
    unsubscribe();
  }
}
