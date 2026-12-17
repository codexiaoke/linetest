import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ModificationCardSchema, VideoToolSchemas } from '@linetest/contracts';
import { SessionLog, WorkRepository } from '../../domains/work/index.js';
import { coreDomain } from '../../infra/ports.js';
import { builtInDirectorSkills } from '../session/skills-loader.js';
import { ToolDispatcher, extractQualitySignals, type DirectorWorkPort } from '../runtime/index.js';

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

const scene = {
  summary: '标题',
  runtime: 'html',
  clipId: 'intro',
  fileName: 'next.ts',
  takeId: 'next',
  label: '下一版',
  code: 'export function renderFrame(){return "<p>标题</p>"}',
};
function sceneCard() {
  return ModificationCardSchema.parse({
    cardId: 'd57fe37f-old',
    status: 'accepted',
    autoAccepted: true,
    summary: '标题',
    commands: [
      {
        type: 'add_take',
        clipId: scene.clipId,
        take: {
          id: 'prev',
          label: '前版',
          payload: { kind: 'custom_scene', runtime: 'html', path: 'scenes/intro.ts', props: {} },
        },
      },
    ],
  });
}
it('同一片段自动接受后误传旧卡号，按新候选制卡，手动模式和跨片段不改写', async () => {
  const card = sceneCard();
  work.log.add('agent', { kind: 'modification', card });
  const args = { ...scene, supersedesCardId: '#d57fe37f' };
  const run = (clipId: string, callId: string) =>
    dispatcher.dispatch(call('propose_custom_scene', { ...args, clipId }, callId), signal);
  const execute = vi.fn(async (_name: string, input: unknown) => input);
  work.executeVideoTool = execute;
  expect(JSON.stringify(await run('intro', 'a'))).toContain('自动接受');
  expect(execute.mock.calls[0]?.[1]).not.toHaveProperty('supersedesCardId');
  await run('other', 'b');
  work.getPermissionMode = () => 'approval_required';
  await run('intro', 'c');
  for (const [, input] of execute.mock.calls.slice(1))
    expect(input).toHaveProperty('supersedesCardId', '#d57fe37f');
});

it('批量配音回执明确区分本批发声时长、实际终点和全片秒数', async () => {
  work.executeVideoTool = async (name) =>
    name === 'get_work_outline'
      ? { totalDurationTicks: 3_790_942 }
      : {
          rangesByClip: {
            last: { startTick: 3_730_942, endTick: 3_790_942 },
            first: { startTick: 60_000, endTick: 120_000 },
          },
        };
  const outline = await dispatcher.dispatch(call('get_work_outline'), signal);
  expect(JSON.stringify(outline.content)).toContain('63.182');
  const batch = await dispatcher.dispatch(
    call('propose_narration', { mode: 'synthesize' }),
    signal,
  );
  expect(JSON.stringify(batch.content)).toContain('本批配音合计 2.000 秒，最晚结束于 63.182 秒');
  expect(JSON.stringify(batch.content)).toContain('重配');
});

it('已自动接受的卡改为抽取当前正式时间轴，待审卡保留投影', async () => {
  const card = sceneCard();
  work.log.add('agent', { kind: 'modification', card });
  work.log.add('agent', {
    kind: 'modification',
    card: { ...card, cardId: 'pending', status: 'pending', autoAccepted: false },
  });
  const run = (cardId: string) =>
    dispatcher.dispatch(
      call('preview', { mode: 'frames', cardId, frameIndices: [3] }, cardId),
      signal,
    );
  const result = await run(card.cardId);
  expect(JSON.stringify(result)).toContain('正式时间轴');
  expect(work.executeVideoTool).toHaveBeenCalledWith(
    'preview',
    { mode: 'frames', frameIndices: [3] },
    signal,
    id,
  );
  await run('pending');
  expect(work.executeVideoTool).toHaveBeenLastCalledWith(
    'preview',
    expect.objectContaining({ cardId: 'pending' }),
    signal,
    id,
  );
});

it('反复排版失败按片段提示，成功后清零，不增加回合也不拦截后续版本', async () => {
  let broken = true;
  work.executeVideoTool = async () => ({
    card: sceneCard(),
    diagnostics: broken ? [{ code: 'text_truncated', message: '标题' }] : [],
  });
  const propose = async (callId: string) =>
    JSON.stringify(await dispatcher.dispatch(call('propose_custom_scene', scene, callId), signal));
  expect(await propose('1')).not.toContain('连续');
  expect(await propose('2')).not.toContain('连续');
  expect(await propose('3')).toContain('连续 3 版');
  expect(await propose('4')).not.toContain('连续');
  expect(await propose('5')).toContain('连续 5 版');
  broken = false;
  expect(await propose('6')).not.toContain('连续');
  broken = true;
  expect(await propose('7')).not.toContain('连续');
});

it('内置导演只吸附 0.2 秒内的底乐接缝，包含、重复和明显重叠仍报错', async () => {
  const segment = { startTick: 0, endTick: 60_000, presetId: 'minimal_focus' };
  const run = (startTick: number, endTick: number) =>
    dispatcher.dispatch(
      call(
        'propose_auto_edit',
        {
          kind: 'audio_package',
          summary: '底乐',
          bgmSegments: [{ ...segment, startTick, endTick }, segment],
        },
        String(startTick),
      ),
      signal,
    );
  const result = await run(48_000, 100_000);
  expect(result.isError).toBe(false);
  expect(JSON.stringify(result)).toContain('底乐');
  expect(work.executeVideoTool).toHaveBeenCalledWith(
    'propose_auto_edit',
    expect.objectContaining({
      bgmSegments: [
        expect.objectContaining({ startTick: 48_000 }),
        expect.objectContaining({ endTick: 48_000 }),
      ],
    }),
    signal,
    id,
  );
  for (const [a, b] of [
    [47_999, 100_000],
    [50_000, 55_000],
    [0, 60_000],
  ] as const)
    expect((await run(a, b)).isError).toBe(true);
  expect(work.executeVideoTool).toHaveBeenCalledTimes(1);
});

it('结构化质检区分建议和硬伤，按类别去重', () => {
  const tips = extractQualitySignals(
    'preview',
    {},
    {
      frames: [{ issues: [{ kind: 'font_too_small' }] }, { issues: [{ kind: 'text_overflow' }] }],
      review: { staticWarnings: ['停顿'], transitionOverlapSec: 0 },
    },
  );
  expect(tips.advice).toHaveLength(4);
  expect(tips.hard).toEqual([]);
  expect(tips.advice).toContain('text_overflow');
  expect(
    extractQualitySignals(
      'preview',
      {},
      {
        frames: [
          {
            issues: [
              { kind: 'overflow' },
              { kind: 'overflow' },
              { kind: 'face_occluded' },
              { kind: 'text_occluded' },
            ],
          },
        ],
      },
    ).hard,
  ).toEqual(['overflow', 'face_occluded', 'text_occluded']);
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
  expect(
    extractQualitySignals(
      'preview',
      {},
      {
        frames: [{ issues: [] }],
        review: {
          seamWarnings: ['主画面轨在 17.0s–21.7s 存在 4.7 秒空档（期间旁白仍在播放）'],
        },
      },
    ).hard,
  ).toContain('main_track_gap');
  expect(
    extractQualitySignals(
      'export',
      { kind: 'preflight' },
      {
        ok: true,
        issues: [
          {
            severity: 'warning',
            category: 'layout',
            message: '主画面轨在 17.0s–21.7s 存在 4.7 秒空档（期间旁白仍在播放）',
          },
        ],
      },
    ).hard,
  ).toContain('main_track_gap');
});

it('后台对话只纠正本对话自动接受的卡，未知、歧义和其他对话的引用留给正式处理器', async () => {
  const card = sceneCard();
  work.log.add('agent', { kind: 'modification', card });
  const foreground = work.log.createConversation();
  work.log.add('agent', { kind: 'modification', card: { ...card, cardId: 'foreground' } });
  const execute = vi.fn(async (_name: string, input: unknown) => input);
  work.executeVideoTool = execute;
  const preview = (cardId: string, callId = cardId) =>
    dispatcher.dispatch(
      call('preview', { mode: 'frames', cardId, frameIndices: [1] }, callId),
      signal,
    );
  await preview('#d57fe37f');
  await dispatcher.dispatch(
    call('propose_custom_scene', { ...scene, supersedesCardId: card.cardId }),
    signal,
  );
  expect(execute.mock.calls[0]?.[1]).not.toHaveProperty('cardId');
  expect(execute.mock.calls[1]?.[1]).not.toHaveProperty('supersedesCardId');
  work.log.addToConversation(id, 'agent', {
    kind: 'modification',
    card: { ...card, cardId: 'd57fe37f-new' },
  });
  for (const ref of ['unknown', 'foreground', '#d57fe37f']) {
    await preview(ref, 'check-' + ref);
    expect(execute).toHaveBeenLastCalledWith(
      'preview',
      expect.objectContaining({ cardId: ref }),
      signal,
      id,
    );
  }
  expect(work.log.state.activeConversationId).toBe(foreground);
});

it('未知卡不抢先截断正式工具的校验错误', async () => {
  work.executeVideoTool = async () => {
    throw Error('正式投影校验失败');
  };
  const result = await dispatcher.dispatch(
    call('preview', { mode: 'frames', cardId: 'unknown', frameIndices: [0] }),
    signal,
  );
  expect(result.content).toEqual([{ type: 'text', text: '正式投影校验失败' }]);
});

it('单句和批量按录音实长及正文字符数报告字数与语速，单句不误报超时催促', async () => {
  const words = [{ id: 'word', text: '**听见**，世界！', startTick: 0, endTick: 60_000 }];
  work.executeVideoTool = async () => ({
    clipId: 'vo-1',
    durationTicks: 120_000,
    workDurationTicks: 600_000,
    words,
  });
  const single = await dispatcher.dispatch(
    call('propose_narration', { mode: 'synthesize', clipIds: ['vo-1'] }, 'one'),
    signal,
  );
  const singleText = JSON.stringify(single.content);
  expect(singleText).toContain('vo-1 2.00s（4字，2.0字/秒）；全片当前 10.000 秒。');
  expect(singleText).not.toContain('超时');
  work.executeVideoTool = async () => ({
    durationByClip: { 'vo-1': 120_000, 'vo-2': 60_000 },
    rangesByClip: {
      'vo-1': { startTick: 0, endTick: 120_000 },
      'vo-2': { startTick: 180_000, endTick: 240_000 },
    },
    wordsByClip: { 'vo-1': words, 'vo-2': words },
  });
  const batch = await dispatcher.dispatch(
    call('propose_narration', { mode: 'synthesize' }),
    signal,
  );
  const batchText = JSON.stringify(batch.content);
  expect(batchText).toContain('vo-1 2.00s（4字，2.0字/秒） · vo-2 1.00s（4字，4.0字/秒）');
  expect(batchText).toContain('如需缩时');
  expect(batchText).toContain('只重配改动句');
});

it('search_templates 与 inspect_template 按只读并发执行，不互相阻塞写锁', async () => {
  let active = 0;
  let peak = 0;
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  work.executeVideoTool = async () => {
    active += 1;
    peak = Math.max(peak, active);
    if (peak >= 2) release?.();
    await gate;
    active -= 1;
    return { items: [], total: 0 };
  };
  await dispatcher.dispatchBatch(
    [
      call('search_templates', {}, 's1'),
      call('inspect_template', { id: 'style_deep_space' }, 'i1'),
    ],
    signal,
  );
  expect(peak).toBe(2);
});
