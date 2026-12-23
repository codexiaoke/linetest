import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, expect, it, vi } from 'vitest';
import { UserRequestCardSchema, VideoToolSchemas, type UserRequestCard } from '@linetest/contracts';
import { AssetAnalysisService } from '../../domains/media/analysis/asset-analysis-service.js';
import { SpeechRecognitionService } from '../../domains/speech/recognition/speech-recognition.js';
import type { WorkbenchHostController } from '../../workbench/workbench-controller.js';
import { analysisGate, testFfmpeg } from '../../__tests__/fixtures/asset-analysis-fixtures.js';
import {
  callDirector,
  currentWork,
  tone,
  withMediaWork,
} from '../../__tests__/fixtures/media-fixtures.js';

afterEach(() => vi.restoreAllMocks());
const wait = { timeout: 10_000 };
const pick = { kind: 'pick_files', reason: '请选素材' };
const record = { kind: 'record_voice', reason: '请录音', script: '你好' };
const consent = (assetIds: string[]) => ({
  kind: 'transcribe_consent',
  reason: '请确认',
  assetIds,
});
const response = (requestId: string, action: string) => ({
  type: 'user_request_response',
  requestId,
  action,
});
const cards = (host: WorkbenchHostController) =>
  host
    .getSnapshot()
    .session.messages.flatMap((m) =>
      m.items.filter((item): item is UserRequestCard => item.kind === 'user_request'),
    );
const userMessages = (host: WorkbenchHostController) =>
  host.getSnapshot().session.messages.filter((m) => m.role === 'user');

/** 合成智能体只记录实际收到的提示。首轮可由测试显式停止，工具走本次握手的真实套接字。 */
async function director(host: WorkbenchHostController, root: string, hold = false) {
  const file = join(root, 'agent.cjs');
  const endpoint = join(root, 'bridge.json');
  const prompts = join(root, 'prompts.jsonl');
  writeFileSync(
    file,
    `
    const fs = require('node:fs');
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) return;
      let result = {};
      if (method === 'initialize') result = { protocolVersion: params.protocolVersion };
      if (method === 'session/new') {
        fs.writeFileSync(${JSON.stringify(endpoint)}, JSON.stringify(Object.fromEntries(
          params.mcpServers[0].env.map(e => [e.name, e.value]))));
        result = { sessionId: 'local' };
      }
      if (method === 'session/prompt') {
        fs.appendFileSync(${JSON.stringify(prompts)}, JSON.stringify(params.prompt) + '\\n');
        if (params.prompt[0].text === '等待') {
          console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'local',
            update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'确认以下事项'}}}}));
          return;
        }
        result = { stopReason: 'end_turn' };
      }
      console.log(JSON.stringify({ id, jsonrpc:'2.0', result }));
    });
  `,
  );
  await host.dispatch({
    type: 'set_preferred_agent',
    preferredAgent: { id: 'synthetic', command: process.execPath, args: [file] },
  });
  const turn = host.dispatch({ type: 'send_prompt', text: hold ? '等待' : '开始' });
  if (hold)
    await vi.waitFor(
      () => expect(host.getSnapshot().session.messages.at(-1)?.role).toBe('agent'),
      wait,
    );
  else await turn;
  const env = JSON.parse(readFileSync(endpoint, 'utf8'));
  const socket = createConnection(String(env.LINETEST_SOCKET));
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  socket.write(JSON.stringify({ token: env.LINETEST_TOKEN }) + '\n');
  expect(JSON.parse(String((await lines.next()).value))).toEqual({
    ready: true,
    extraTools: [expect.objectContaining({ name: 'search_wikimedia_media' })],
  });
  async function call(name: string, input: unknown): Promise<unknown> {
    socket.write(JSON.stringify({ id: 'r', name, input }) + '\n');
    const reply = JSON.parse(String((await lines.next()).value));
    if (reply.error) throw new Error(String(reply.error));
    return reply.output;
  }
  return {
    turn,
    call,
    async ask(input: unknown) {
      const output = await call('ask_user', input);
      const { requestId, status } = VideoToolSchemas.ask_user.output.options[0].parse(output);
      expect(status).toBe('pending');
      expect(cards(host).at(-1)).toMatchObject({ requestId, status });
      return requestId;
    },
    async replies(count: number) {
      await vi.waitFor(() => {
        expect(host.getSnapshot().session.prompting).toBe(false);
        expect(userMessages(host)).toHaveLength(count + 1);
      }, wait);
      return readFileSync(prompts, 'utf8')
        .trim()
        .split('\n')
        .slice(1)
        .map((line) => JSON.parse(line) as { text: string }[]);
    },
  };
}

const start = { kind: 'confirm', purpose: 'start', reason: '旁白解释派单，画面标出路线' };
const scene = { code: 'export function renderFrame() { return { html: "<div>路线</div>" } }' };

it('ACP 工具桥拦截新片制作，谢绝只结案，重开后仍需确认', async () => {
  await withMediaWork(async (host, directory, root) => {
    const f = await director(host, root);
    const acp = host['current']?.acp;
    assert(acp);
    const reply = vi.spyOn(acp, 'replyToUserRequest');
    await expect(f.call('write_scene', scene)).rejects.toThrow('新片要先让用户看过稿子');
    await expect(
      f.call('speak_narration', {
        items: [{ text: '系统先筛选可用骑手' }],
        synthesize: true,
      }),
    ).rejects.toThrow('新片要先让用户看过稿子');
    const id = await f.ask(start);
    await expect(host.dispatch(response(id, 'consent'))).rejects.toThrow('不匹配');
    await host.dispatch(response(id, 'decline'));
    await host.dispatch(response(id, 'approve'));
    expect(reply).not.toHaveBeenCalled();
    expect(cards(host)[0]?.status).toBe('declined');
    expect(await f.replies(0)).toEqual([]);
    await expect(f.call('write_scene', scene)).rejects.toThrow('新片要先让用户看过稿子');
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    await expect(callDirector(host, 'write_scene', scene)).rejects.toThrow(
      '新片要先让用户看过稿子',
    );
    await host.dispatch({ type: 'send_prompt', text: '按这个做吧' });
    await expect(callDirector(host, 'write_scene', scene)).resolves.toHaveProperty('clipId');
  });
});

it('同用途的新卡取代旧卡，发文字只结案待处理的确认卡，重开仍能按回复制作', async () => {
  await withMediaWork(async (host, directory, root) => {
    const f = await director(host, root);
    const first = await f.ask(start);
    const other = await f.ask({ ...start, purpose: 'polish' });
    const next = await f.ask({ ...start, reason: '新版方案' });
    const files = await f.ask(pick);
    await expect(host.dispatch(response(files, 'approve'))).rejects.toThrow('不匹配');
    await host.dispatch(response(first, 'approve'));
    expect(cards(host).map((c) => c.status)).toEqual([
      'superseded',
      'pending',
      'pending',
      'pending',
    ]);
    await expect(f.call('write_scene', scene)).rejects.toThrow('新片要先让用户看过稿子');
    await host.dispatch({ type: 'send_prompt', text: '第二段讲派单吧' });
    await host.dispatch(response(next, 'approve'));
    await host.dispatch(response(other, 'decline'));
    expect(cards(host).map((c) => c.status)).toEqual([
      'superseded',
      'replied',
      'replied',
      'pending',
    ]);
    expect(await f.replies(1)).toMatchObject([[{ text: '第二段讲派单吧' }]]);
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    expect(cards(host).map((c) => c.status)).toEqual([
      'superseded',
      'replied',
      'replied',
      'pending',
    ]);
    await expect(callDirector(host, 'write_scene', scene)).resolves.toHaveProperty('clipId');
  });
});

it('旧选择卡不要求用途或新增字段', () => {
  const legacy = {
    kind: 'user_request',
    requestId: 'old',
    reason: '素材',
    request: { type: 'pick_files', accept: ['image'], multiple: false },
    status: 'done',
    resultAssetIds: ['a'],
  };
  expect(UserRequestCardSchema.parse(legacy)).toEqual(legacy);
});

it('选择取消后可重试，多选只登记，按指纹去重，重复操作幂等，卡与引用可重开', async () => {
  const choose = vi.fn<() => Promise<string[]>>().mockResolvedValueOnce([]);
  await withMediaWork(
    async (host, directory, root) => {
      const f = await director(host, root);
      const id = await f.ask({ ...pick, accept: ['image'], multiple: true });
      const before = currentWork(host).tracks;
      const req = response(id, 'pick');
      await expect(host.dispatch(response(id, 'consent'))).rejects.toThrow('不匹配');
      await host.dispatch(req);
      expect(choose).toHaveBeenCalledWith({
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: '素材', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
      });
      expect(cards(host)[0]?.status).toBe('pending');
      const paths = Array.from({ length: 13 }, (_, i) => {
        const path = join(root, '图片' + i + '.png');
        writeFileSync(path, String(i));
        return path;
      });
      choose.mockResolvedValueOnce([...paths, paths[0] ?? '']);
      await Promise.all([host.dispatch(req), host.dispatch(req)]);
      await host.dispatch(response(id, 'decline'));
      const work = currentWork(host);
      const ids = work.assets.map((a) => a.id);
      expect(choose).toHaveBeenCalledTimes(2);
      expect(work.tracks).toEqual(before);
      expect(ids).toHaveLength(13);
      expect(cards(host)[0]).toMatchObject({ status: 'done', resultAssetIds: ids });
      const text = '选好了 13 个素材。其余的素材可以在作品素材里查看。';
      const [reply] = await f.replies(1);
      expect(reply?.[0]?.text).toBe(text);
      expect(reply?.[1]?.text).toContain('assetId: ' + ids[11]);
      expect(reply?.[1]?.text).not.toContain('assetId: ' + ids[12]);
      expect(JSON.stringify(reply)).not.toContain(root);
      const messages = host.getSnapshot().session.messages;
      expect(messages.at(-2)).toMatchObject({
        role: 'agent',
        items: [{ requestId: id, status: 'done' }],
      });
      expect(messages.at(-1)).toMatchObject({
        items: [{ text }],
        references: ids
          .slice(0, 12)
          .map((assetId, i) => ({ kind: 'asset', assetId, label: '图片' + i + '.png' })),
      });
      await host.dispatch({ type: 'close_work' });
      await host.dispatch({ type: 'open_work', directory });
      expect(host.getSnapshot().session.messages).toEqual(messages);
      await host.dispatch(req);
      expect(choose).toHaveBeenCalledTimes(2);
    },
    { chooseRequestFiles: choose },
  );
});

it('原回合不等卡片回答，完成和拒绝按操作顺序逐轮通知，录音只归档且保留原有上限', async () => {
  const choose = vi.fn<() => Promise<string[]>>();
  await withMediaWork(
    async (host, directory, root) => {
      const f = await director(host, root, true);
      const selection = await f.ask({ ...pick, multiple: false });
      const voice = await f.ask(record);
      const later = await f.ask(pick);
      const skipped = await f.ask(record);
      expect(
        host
          .getSnapshot()
          .session.messages.at(-1)
          ?.items.map((i) => i.kind),
      ).toEqual(['text', 'user_request', 'user_request', 'user_request', 'user_request']);
      const req = response(voice, 'recorded');
      await expect(host.dispatch({ ...req, wavBase64: 'A'.repeat(70_000_000) })).rejects.toThrow(
        '50 MiB',
      );
      expect(cards(host)[1]?.status).toBe('pending');
      const before = currentWork(host).tracks;
      const wavBase64 = tone(9840).toString('base64');
      await host.dispatch({ ...req, wavBase64 });
      await host.dispatch({ ...req, wavBase64 });
      const asset = currentWork(host).assets[0];
      assert(asset);
      expect(asset.location).toMatchObject({
        kind: 'archived',
        path: expect.stringMatching(/^assets\/voice-rec-/),
      });
      expect(existsSync(join(directory, asset.location.path))).toBe(true);
      expect(cards(host)[1]).toMatchObject({ status: 'done', resultAssetIds: [asset.id] });
      await host.dispatch(response(later, 'decline'));
      await host.dispatch(response(later, 'pick'));
      await host.dispatch(response(skipped, 'decline'));
      const path = join(root, '开场.jpg');
      writeFileSync(path, 'image');
      choose.mockResolvedValueOnce([path]);
      await host.dispatch(response(selection, 'pick'));
      expect(choose).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ properties: ['openFile'] }),
      );
      expect(currentWork(host).tracks).toEqual(before);
      expect(userMessages(host)).toHaveLength(1);
      await host.dispatch({ type: 'cancel_prompt' });
      await f.turn;
      const replies = await f.replies(4);
      expect(replies.map(([first]) => first?.text)).toEqual([
        '录好了，时长 1.2 秒。',
        '这次先不选素材。',
        '这次先不录。',
        '选好了 1 个素材。',
      ]);
      expect(replies[0]?.[1]?.text).toContain('assetId: ' + asset.id);
      expect(replies[1]).toHaveLength(1);
      expect(replies[2]).toHaveLength(1);
      expect(replies[3]?.[1]?.text).toContain('素材「开场.jpg」');
      expect(cards(host).map((c) => c.status)).toEqual(['done', 'done', 'declined', 'declined']);
    },
    { chooseRequestFiles: choose },
  );
});

it.skipIf(!testFfmpeg)('只为等待同意的素材出卡，逐个调用原转写入口，失效名单整批拒绝', async () => {
  const asr = vi.spyOn(SpeechRecognitionService.prototype, 'transcribe').mockResolvedValue({
    protocol: 'linetest-asr/1',
    segments: [{ text: '你好', startTick: 0, endTick: 30000, words: [] }],
  });
  const transcribe = vi.spyOn(AssetAnalysisService.prototype, 'transcribe');
  await withMediaWork(async (host, _, root) => {
    const f = await director(host, root);
    await host.dispatch({
      type: 'configure_plugin',
      pluginId: 'openai_speech',
      enabled: true,
      settings: { baseUrl: 'https://asr.example.test', apiKey: 'synthetic-only' },
    });
    for (const i of [1, 2, 3]) {
      const path = join(root, '访谈' + i + '.wav');
      writeFileSync(path, tone(8000 * i));
      await host.dispatch({ type: 'import_asset', filePath: path });
    }
    const ids = currentWork(host).assets.map((a) => a.id);
    await vi.waitFor(
      () =>
        expect(ids.map((id) => host.getSnapshot().assetAnalysis[id]?.transcriptStatus)).toEqual(
          Array(3).fill('awaiting_consent'),
        ),
      wait,
    );
    await expect(f.ask(consent([...ids, 'missing']))).rejects.toThrow('不存在');
    expect(cards(host)).toHaveLength(0);
    const stale = await f.ask(consent(ids));
    const skip = await f.ask(consent(ids));
    const send = await f.ask(consent(ids.slice(1)));
    expect(asr).not.toHaveBeenCalled();
    await host.dispatch(response(skip, 'decline'));
    expect(transcribe).not.toHaveBeenCalled();
    await host.dispatch(response(send, 'consent'));
    await host.dispatch(response(send, 'consent'));
    await expect(host.dispatch(response(stale, 'consent'))).rejects.toThrow('未在等待');
    await expect(f.ask(consent(ids))).rejects.toThrow('未在等待');
    expect(transcribe.mock.calls).toEqual(ids.slice(1).map((id) => [id]));
    expect(cards(host)).toHaveLength(3);
    await vi.waitFor(() => expect(asr).toHaveBeenCalledTimes(2), wait);
    const replies = await f.replies(2);
    expect(replies.map(([first]) => first?.text)).toEqual([
      '先不上传云端识别。',
      '同意把这 2 个素材的音轨发到云端识别。',
    ]);
    expect(
      userMessages(host)
        .at(-1)
        ?.references?.map((ref) => ref.kind === 'asset' && ref.assetId),
    ).toEqual(ids.slice(1));
    expect(cards(host)[2]).toMatchObject({ status: 'done', resultAssetIds: ids.slice(1) });
    await host.dispatch({
      type: 'save_speech_recognition',
      config: { driver: 'mcp', command: '' },
    });
    await expect(f.ask(consent(ids))).rejects.toThrow('当前识别在本机进行，不需要用户同意');
    expect(cards(host)).toHaveLength(3);
  });
});

it('打开选择框时切换作品拒绝迟到结果，重开后仍可处理并把回执发给导演', async () => {
  const pending = analysisGate();
  const choose = vi.fn<() => Promise<string[]>>();
  await withMediaWork(
    async (host, directory, root) => {
      const f = await director(host, root);
      const id = await f.ask(pick);
      const req = response(id, 'pick');
      const path = join(root, '素材.jpg');
      writeFileSync(path, 'test');
      choose.mockImplementationOnce(async () => {
        await pending.promise;
        return [path];
      });
      const choosing = host.dispatch(req);
      await vi.waitFor(() => expect(choose).toHaveBeenCalledOnce());
      await host.dispatch({ type: 'create_work', directory: join(root, 'other'), title: '其他' });
      pending.resolve();
      await expect(choosing).rejects.toThrow('原作品已关闭');
      await expect(host.dispatch(req)).rejects.toThrow('请求卡不存在');
      expect(currentWork(host).assets).toHaveLength(0);
      await host.dispatch({ type: 'close_work' });
      await expect(host.dispatch(req)).rejects.toThrow('请先打开作品');
      await host.dispatch({ type: 'open_work', directory });
      expect(currentWork(host).assets).toHaveLength(0);
      expect(cards(host)[0]?.status).toBe('pending');
      await host.dispatch(response(id, 'decline'));
      await host.dispatch(response(id, 'decline'));
      expect(cards(host)[0]?.status).toBe('declined');
      // 重开作品后连接尚未建立时，回执会先连接再发出，不再被丢弃。
      await vi.waitFor(
        () =>
          expect(
            host
              .getSnapshot()
              .session.messages.filter((m) => m.role === 'user')
              .at(-1),
          ).toMatchObject({ items: [{ text: '这次先不选素材。' }] }),
        // 重新握手在整套测试并发时可能超过默认 1 秒。
        { timeout: 15_000 },
      );
    },
    { chooseRequestFiles: choose },
  );
});
