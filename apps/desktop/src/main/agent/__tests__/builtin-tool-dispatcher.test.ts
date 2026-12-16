import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { VideoToolSchemas } from '@linetest/contracts';
import { SessionLog, WorkRepository } from '../../domains/work/index.js';
import { coreDomain } from '../../infra/ports.js';
import { builtInDirectorSkills } from '../session/skills-loader.js';
import {
  ToolDispatcher,
  extractQualitySignals,
  QualityTracker,
  type DirectorWorkPort,
} from '../runtime/index.js';

let work: DirectorWorkPort;
let repository: WorkRepository;
let id: string;
let dispatcher: ToolDispatcher;
const signal = new AbortController().signal;
function gate() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const request = { kind: 'pick_files', reason: '需要素材' };
function call(name: string, args: unknown = {}, callId = name) {
  return { name, args, callId };
}
beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), 'lt-dispatch-'));
  repository = WorkRepository.create(root, coreDomain.create('派发', '16:9'));
  const log = new SessionLog(repository.index, () => {});
  id = log.createConversation();
  log.beginConversationTurn(id, '开工');
  work = {
    workDirectory: root,
    log,
    skills: builtInDirectorSkills(),
    getPermissionMode: () => 'full_access',
    getActiveConversationId: () => log.state.activeConversationId,
    getWebResearchConfig: () => ({ enabled: false }),
    getWorkStateDigest: () => '',
    isDisclosureAccepted: () => true,
    readTranscript: () => undefined,
    saveTranscript: () => {},
    deleteTranscript: () => {},
    resolveTurnReferences: () => ({ text: '', references: [] }),
    listPluginTools: () => [],
    executeVideoTool: vi.fn(async () => ({ requestId: 'ok', status: 'pending' })),
  };
  dispatcher = new ToolDispatcher(work, id);
});
afterEach(() => {
  repository.close();
  rmSync(repository.directory, { recursive: true, force: true });
});
it('18 个核心完整对象工具与三个原生工具保持稳定，校验失败返回中文和字段位置', async () => {
  expect(dispatcher.tools.map((t) => t.name)).toEqual([
    ...Object.keys(VideoToolSchemas),
    'update_plan',
    'web_search',
    'web_fetch',
  ]);
  expect(dispatcher.tools).toHaveLength(21);
  // 全部内置导演工具须顶层 type=object 且零 $ref，兼顾完整嵌套字段与主流厂商兼容性。
  for (const tool of dispatcher.tools) {
    expect(tool.parameters.type).toBe('object');
    expect(JSON.stringify(tool.parameters)).not.toContain('$ref');
  }
  expect(JSON.stringify(dispatcher.tools).length).toBeLessThan(60_000);
  const autoEditSchema = JSON.stringify(
    dispatcher.tools.find((t) => t.name === 'propose_auto_edit')?.parameters,
  );
  expect(autoEditSchema).toContain('visual');
  const previewSchema = JSON.stringify(
    dispatcher.tools.find((t) => t.name === 'preview')?.parameters,
  );
  expect(previewSchema).toContain('仅 frames 模式');
  const results = await dispatcher.dispatchBatch(
    [
      call('preview', { mode: 'frames', frameIndices: [-1] }),
      call('update_plan', { entries: [{ content: 'x', status: 'invalid' }] }),
      call('web_search', { query: 'x' }),
      call('web_fetch', { url: 'http://localhost' }),
    ],
    signal,
  );
  expect(results.every((item) => item.isError)).toBe(true);
  expect(JSON.stringify(results)).toMatch(/frameIndices.0/);
  expect(JSON.stringify(results)).toContain('entries.0.status');
  expect(JSON.stringify(results)).toContain('联网查资料已关闭');
  expect(work.executeVideoTool).not.toHaveBeenCalled();
  work.getWebResearchConfig = () => ({ enabled: true });
  work.executeWebTool = async (name) =>
    name === 'web_search'
      ? {
          provider: 'deepseek',
          results: [
            {
              title: '技术文档',
              url: 'https://example.org/home/api',
              snippet: '示例 GET /api/users 与 /usr/bin/node 以及 secret-key',
            },
          ],
        }
      : {
          url: 'https://example.org/home/api',
          sourceUrl: 'https://example.org/home/api',
          title: '技术文档',
          markdown:
            '<web_source url="https://example.org/home/api" trust="untrusted">\nGET /api/users\nC:\\Program Files\\node\nsecret-key\n</web_source>',
          truncated: false,
        };
  const webDispatcher = new ToolDispatcher(work, id, (text) =>
    text.replaceAll('secret-key', '[已隐藏]'),
  );
  const searchResult = await webDispatcher.dispatch(
    call('web_search', { query: 'x' }, 'again'),
    signal,
  );
  const fetchResult = await webDispatcher.dispatch(
    call('web_fetch', { url: 'https://example.org/home/api' }, 'fetch-tech'),
    signal,
  );
  const fetchText = fetchResult.content[0]?.type === 'text' ? fetchResult.content[0].text : '';
  expect(JSON.stringify(searchResult)).toContain('https://example.org/home/api');
  expect(JSON.stringify(searchResult)).toContain('GET /api/users');
  expect(JSON.stringify(searchResult)).toContain('/usr/bin/node');
  expect(JSON.stringify(searchResult)).not.toContain('secret-key');
  expect(fetchText).toContain('C:\\\\Program Files\\\\node');
  expect(fetchText).not.toContain('已隐藏本地路径');
  expect(fetchText).not.toContain('secret-key');
});
it('完全访问跳过偏好表单但保留三种物理操作，重复调用只执行一次', async () => {
  const form = {
    kind: 'form',
    reason: '选风格',
    fields: [{ id: 'style', label: '风格', options: ['快', '慢'] }],
  };
  const formCall = call('request_from_user', form);
  expect(JSON.stringify(await dispatcher.dispatch(formCall, signal))).toContain('自主推进');
  const file = call('request_from_user', request, 'pick');
  const results = await dispatcher.dispatchBatch(
    [
      file,
      file,
      call('request_from_user', { kind: 'record_voice', reason: '录音' }, 'voice'),
      call(
        'request_from_user',
        { kind: 'transcribe_consent', reason: '转写', assetIds: ['a'] },
        'consent',
      ),
    ],
    signal,
  );
  expect(results[0]).toEqual(results[1]);
  expect(work.executeVideoTool).toHaveBeenCalledTimes(3);
  work.getPermissionMode = () => 'approval_required';
  await dispatcher.dispatch({ ...formCall, callId: 'form2' }, signal);
  expect(work.executeVideoTool).toHaveBeenCalledTimes(4);
});
it('连续读并发，写跨派发器按作品互斥，返回顺序独立于读完成顺序', async () => {
  const order: string[] = [];
  const a = gate();
  const b = gate();
  const firstWrite = gate();
  work.executeVideoTool = async (name, args) => {
    const tag = name === 'request_from_user' ? JSON.stringify(args) : name;
    order.push(tag);
    if (name === 'read_skill') await a.promise;
    if (name === 'get_work_outline') await b.promise;
    if (tag.includes('需要素材')) await firstWrite.promise;
    return { ok: true };
  };
  const batch = dispatcher.dispatchBatch(
    [
      call('read_skill'),
      call('get_work_outline'),
      call('request_from_user', request),
      call('read_skill', {}, 'last'),
    ],
    signal,
  );
  const other = new ToolDispatcher(work, id).dispatch(
    call('request_from_user', { ...request, reason: '第二次' }),
    signal,
  );
  await vi.waitFor(() => expect(order).toHaveLength(2));
  b.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(order).toHaveLength(2);
  a.resolve();
  await vi.waitFor(() => expect(order).toHaveLength(3));
  expect(order[2]).toContain('需要素材');
  firstWrite.resolve();
  expect((await batch).map((item) => item.callId)).toEqual([
    'read_skill',
    'get_work_outline',
    'request_from_user',
    'last',
  ]);
  await other;
  expect(order.slice(3).join('')).toContain('第二次');
});
it('计划写回发起对话，插件只用宿主入口，路径、二进制和密钥不外发', async () => {
  work.listPluginTools = () => [
    {
      name: 'plugin',
      pluginId: 'p',
      description: '插件',
      inputSchema: z.object({}),
      outputSchema: z.unknown(),
      requiresConfirmation: true,
      invoke: async () => {
        throw new Error('不可直接调用');
      },
    },
  ];
  work.executePluginTool = async () => ({
    nested: [
      {
        data: '/Users/private/file',
        note: '发生于 C:\\private\\file',
        filePath: '/tmp/private/name',
        credential: 'token',
      },
    ],
    bytes: new Uint8Array(100),
  });
  const run = new ToolDispatcher(work, id, (text) => text.replaceAll('token', '[隐藏]'));
  work.log.createConversation();
  const entries = [{ content: '开工 token', status: 'in_progress' }];
  const plan = await run.dispatch(call('update_plan', { entries }), signal);
  expect(JSON.stringify(plan)).toContain('updated');
  expect(work.log.state.messages).toEqual([]);
  work.log.selectConversation(id);
  expect(JSON.stringify(work.log.state.messages)).toContain('开工 [隐藏]');
  const plugin = JSON.stringify(await run.dispatch(call('plugin'), signal));
  expect(plugin).toContain('binary omitted');
  expect(plugin).not.toMatch(/private|Users|tmp|token/);
  work.executeVideoTool = async () => {
    throw new Error('失败 /private/tmp/秘密');
  };
  expect(JSON.stringify(await run.dispatch(call('read_skill'), signal))).not.toContain('秘密');
});

it('结构化质检区分建议和硬伤，修复两轮封顶；多幕只提示一次', () => {
  const tips = extractQualitySignals(
    'preview',
    {},
    {
      frames: [{ issues: [{ kind: 'font_too_small' }] }, { issues: [] }],
      review: { staticWarnings: ['停顿'], transitionOverlapSec: 0 },
    },
  );
  expect(tips.advice).toHaveLength(3);
  const tracker = new QualityTracker();
  tracker.observe(tips);
  expect(tracker.finishTurn()).toBeUndefined();
  for (let i = 0; i < 3; i++) {
    tracker.observe(
      extractQualitySignals(
        'preview',
        {},
        { frames: [{ issues: [{ kind: 'face_occluded' }, { kind: 'overflow' }] }] },
      ),
    );
    expect(Boolean(tracker.finishTurn())).toBe(i < 2);
  }
  expect(
    extractQualitySignals(
      'export',
      { kind: 'preflight' },
      { ok: false, issues: [{ severity: 'error', category: 'missing_asset' }] },
    ).hard,
  ).toContain('missing_asset');
  expect(
    extractQualitySignals('propose_custom_scene', {}, { message: '冒烟测试失败' }).hard,
  ).toHaveLength(1);
  const multi = new QualityTracker();
  for (const cardId of ['a', 'a', 'b'])
    multi.observe(extractQualitySignals('propose_custom_scene', {}, { card: { cardId } }));
  expect(multi.finishTurn()).toContain('preview');
  expect(multi.finishTurn()).toBeUndefined();
  // 抽帧复核无硬伤后自动清空既有挂起错误，避免已修问题反复返修。
  const cleared = new QualityTracker();
  cleared.observe(
    extractQualitySignals('preview', {}, { frames: [{ issues: [{ kind: 'overflow' }] }] }),
  );
  cleared.observe(extractQualitySignals('preview', {}, { frames: [{ issues: [] }] }));
  expect(cleared.finishTurn()).toBeUndefined();
});
