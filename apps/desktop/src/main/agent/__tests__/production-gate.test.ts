import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { VideoToolSchemas } from '@linetest/contracts';
import {
  acceptEdit,
  callDirector,
  currentWork,
  tone,
  withMediaWork,
} from '../../__tests__/fixtures/media-fixtures.js';
import { directorWorkPort } from '../../workbench/director-work-port.js';
import type { WorkbenchHostController } from '../../workbench/workbench-controller.js';
import { pendingTurn, setup, TestWorker } from './director-worker-fixture.js';
import { requestsDirectProduction } from '../video-tools/production-gate.js';

const startError =
  '新片要先让用户看过稿子和画面方案。请用 ask_user 的 confirm（purpose: "start"）请用户确认，然后结束本轮，用户同意后再配音和做画面。';
const polishError =
  '这段画面已经返工 3 次，先停在当前版本。做完其他部分后，把没解决的问题列给用户，用 ask_user 的 confirm（purpose: "polish"）问要不要继续改，然后结束本轮。';
const scene = { code: 'export function renderFrame() { return { html: "<div>开头</div>" } }' };
const narration = { items: [{ text: '第一句旁白' }] };
const confirmStart = { kind: 'confirm', purpose: 'start', reason: '先讲原理，再看案例' };

it.each(['直接做', '直接开始', '直接生成', '直接出片', '不用确认', '不用问我', '别问我'])(
  '允许明确的「%s」，紧邻否定词时不放行',
  (phrase) => {
    expect(requestsDirectProduction('就照方案' + phrase + '吧')).toBe(true);
    for (const prefix of ['不要', '别', '先别', '不能', '不可以', '不要 '])
      expect(requestsDirectProduction(prefix + phrase)).toBe(false);
  },
);

function conversation(host: WorkbenchHostController) {
  const work = host['current'];
  assert(work);
  return work.editor.log;
}

async function write(host: WorkbenchHostController, clipId?: string) {
  return VideoToolSchemas.write_scene.output.parse(
    await callDirector(host, 'write_scene', { ...scene, clipId }),
  );
}

it.each(['approval_required', 'auto', 'full_access'])(
  '%s 新片允许文稿、样式与素材编排，文稿和待审画面不等于已开工',
  async (mode) => {
    const ttsSynthesizer = vi.fn(async () => tone());
    await withMediaWork(
      async (host, _, root) => {
        await host.dispatch({ type: 'set_agent_permission_mode', mode });
        conversation(host).startTurn('讲讲外卖派单，不要直接做');
        await acceptEdit(host, 'edit_timeline', {
          ops: [{ op: 'set_style', aspectRatio: '9:16' }],
        });
        await acceptEdit(host, 'speak_narration', { ...narration, synthesize: false });
        await expect(callDirector(host, 'speak_narration', narration)).rejects.toThrow(startError);
        await expect(
          callDirector(host, 'speak_narration', { ...narration, synthesize: true }),
        ).rejects.toThrow(startError);
        expect(ttsSynthesizer).not.toHaveBeenCalled();
        await expect(write(host)).rejects.toThrow(startError);
        const filePath = join(root, '开头.png');
        writeFileSync(filePath, 'image');
        await host.dispatch({ type: 'import_asset', filePath });
        const [asset] = currentWork(host).assets;
        assert(asset);
        const placed = await callDirector(host, 'edit_timeline', {
          ops: [{ op: 'place_media', assetId: asset.id, track: 'main' }],
        });
        assert('card' in placed && placed.card);
        if (mode === 'approval_required') {
          expect(placed.card.status).toBe('pending');
          await expect(write(host)).rejects.toThrow(startError);
        } else {
          expect(placed.card.status).toBe('accepted');
          await expect(write(host)).resolves.toHaveProperty('clipId');
        }
      },
      { ttsSynthesizer },
    );
  },
);

it('未配引擎时默认只改稿，正式人声轨已有音频后不再拦截', async () => {
  await withMediaWork(async (host) => {
    conversation(host).startTurn('先写稿');
    await acceptEdit(host, 'speak_narration', narration);
    await expect(write(host)).rejects.toThrow(startError);
    await host.dispatch({
      type: 'save_recorded_voice',
      startTick: 300000,
      wavBase64: tone().toString('base64'),
      text: '录音',
      autoAlign: false,
    });
    await expect(write(host)).resolves.toHaveProperty('clipId');
  });
});

it('开工许可只属于发起对话，切换后后台工具仍用原对话的消息判定', async () => {
  await withMediaWork(async (host) => {
    const log = conversation(host);
    const first = log.createConversation();
    log.startTurn('先聊聊');
    await callDirector(host, 'ask_user', confirmStart);
    const second = log.createConversation();
    log.startTurn('这条直接生成');
    const work = host['current'];
    assert(work);
    const port = directorWorkPort(host['ctx'], work);
    const run = (id: string) =>
      port.executeVideoTool('write_scene', scene, new AbortController().signal, id);
    await expect(run(first)).rejects.toThrow(startError);
    await expect(run(second)).resolves.toHaveProperty('clipId');
    log.recordSteer('按方案做', undefined, first);
    await expect(run(first)).resolves.toHaveProperty('clipId');
    log.selectConversation(first);
    expect(log.state.messages.flatMap((m) => m.items)).toContainEqual(
      expect.objectContaining({ status: 'replied' }),
    );
  });
});

it('从成功修改卡计数，创建和返工共四次，失败、其他片段不占次数，重开后仍拦截', async () => {
  await withMediaWork(async (host, directory) => {
    await host.dispatch({ type: 'set_agent_permission_mode', mode: 'auto' });
    const log = conversation(host);
    log.startTurn('直接出片');
    const { clipId } = await write(host);
    await expect(callDirector(host, 'write_scene', { clipId })).rejects.toThrow();
    await expect(
      callDirector(host, 'write_scene', { clipId, code: 'export function (' }),
    ).rejects.toThrow();
    const index = host['current']?.editor.repo.index;
    assert(index);
    vi.spyOn(index, 'beginReview').mockImplementationOnce(() => {
      throw Error('模拟自动接受失败');
    });
    await expect(write(host, clipId)).rejects.toThrow('模拟自动接受失败');
    const other = await write(host);
    for (let i = 0; i < 3; i++) expect((await write(host, clipId)).card.status).toBe('accepted');
    await expect(write(host, clipId)).rejects.toThrow(polishError);
    await expect(write(host, other.clipId)).resolves.toHaveProperty('clipId', other.clipId);
    log.finishTurn('completed');
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    await expect(write(host, clipId)).rejects.toThrow(polishError);
    conversation(host).startTurn('换个配色');
    for (let i = 0; i < 4; i++) await write(host, clipId);
    await expect(write(host, clipId)).rejects.toThrow(polishError);
    conversation(host).recordSteer('保留第一版标题');
    await expect(write(host, clipId)).resolves.toHaveProperty('clipId', clipId);
  });
});

it('重排到末尾的待发引导不能越过新确认或反复清零返工次数', async () => {
  await withMediaWork(async (host) => {
    await host.dispatch({ type: 'set_agent_permission_mode', mode: 'auto' });
    const log = conversation(host);
    log.startTurn('直接生成');
    const question = await callDirector(host, 'ask_user', confirmStart);
    assert('requestId' in question);
    await host.dispatch({
      type: 'user_request_response',
      requestId: question.requestId,
      action: 'decline',
    });
    await expect(write(host)).rejects.toThrow(startError);
    const first = log.recordSteer('再看看');
    const second = log.recordSteer('片尾加字');
    log.finishTurn('completed');
    log.startTurn('再看看', undefined, { steerMessageId: first, queuedSteerIds: [second] });
    const { clipId } = await write(host);
    for (let i = 0; i < 3; i++) await write(host, clipId);
    expect(log.state.messages.at(-1)?.id).toBe(second);
    await expect(write(host, clipId)).rejects.toThrow(polishError);
    log.recordSteer('片尾加字', second);
    await expect(write(host, clipId)).resolves.toHaveProperty('clipId', clipId);
  });
});

it('逐项确认下并发返工只剩一次时，只能再提交一张卡', async () => {
  await withMediaWork(async (host) => {
    const log = conversation(host);
    log.startTurn('不用问我');
    const { clipId } = VideoToolSchemas.write_scene.output.parse(
      await acceptEdit(host, 'write_scene', scene),
    );
    await write(host, clipId);
    await write(host, clipId);
    const results = await Promise.allSettled([write(host, clipId), write(host, clipId)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')?.reason).toEqual(new Error(polishError));
  });
});

it('内置导演完全访问也需确认，批准开工与继续修改各自动回复一次', async () => {
  const worker = new TestWorker(() => {});
  await withMediaWork(
    async (host) => {
      await setup(host);
      await host.dispatch({ type: 'set_agent_permission_mode', mode: 'full_access' });
      const done = host.dispatch({ type: 'send_prompt', text: '讲讲派单' });
      const first = await pendingTurn(worker, 0, '讲讲派单');
      worker.emit({
        type: 'tool_call',
        turnId: first.turnId,
        callId: 'blocked',
        name: 'write_scene',
        args: scene,
      });
      worker.emit({
        type: 'tool_call',
        turnId: first.turnId,
        callId: 'request',
        name: 'ask_user',
        args: confirmStart,
      });
      await vi.waitFor(() => expect(worker.receipts).toHaveLength(2));
      expect(worker.receipts[0]).toMatchObject({ isError: true, content: [{ text: startError }] });
      const card = conversation(host)
        .state.messages.flatMap((m) => m.items)
        .find((i) => i.kind === 'user_request');
      assert(card);
      expect(card.request).toEqual({ type: 'confirm', purpose: 'start' });
      const approve = (requestId: string) =>
        host.dispatch({ type: 'user_request_response', action: 'approve', requestId });
      await Promise.all([approve(card.requestId), approve(card.requestId)]);
      // 回执还在排队，此时只能由卡片的批准状态放行。
      expect(worker.requests).toHaveLength(1);
      const { clipId } = await write(host);
      worker.finish(first);
      await done;
      const second = await pendingTurn(worker, 1, '开始制作吧。');
      for (let i = 0; i < 4; i++) await write(host, clipId);
      await expect(write(host, clipId)).rejects.toThrow(polishError);
      const polish = await callDirector(host, 'ask_user', { ...confirmStart, purpose: 'polish' });
      assert('requestId' in polish);
      worker.finish(second);
      await vi.waitFor(() => expect(host.getSnapshot().session.prompting).toBe(false));
      await approve(polish.requestId);
      await approve(polish.requestId);
      const third = await pendingTurn(worker, 2, '可以，继续改。');
      await expect(write(host, clipId)).resolves.toHaveProperty('clipId', clipId);
      worker.finish(third);
      await vi.waitFor(() => expect(host.getSnapshot().session.prompting).toBe(false));
      expect(worker.requests).toHaveLength(3);
    },
    { createBuiltinWorker: () => worker },
  );
});
