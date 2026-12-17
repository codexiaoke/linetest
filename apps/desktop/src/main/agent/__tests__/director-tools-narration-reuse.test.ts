import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { SpeechService } from '../../domains/speech/index.js';
import { VideoToolSchemas } from '@linetest/contracts';
import { add, clip, narration, openWork, primitive } from './director-tools-harness.js';

it('同句换调用 ID 复用待审卡及接受后的正式录音，改稿、音色、速度均生成新候选', async () => {
  const f = await openWork();
  await f.command(narration('vo-1', '旧稿', 0, 60_000));
  const run = async ({
    text = '今天天气很好。',
    ...extra
  }: { text?: string; voice?: string; speed?: number } = {}) =>
    VideoToolSchemas.speak_narration.output.parse(
      await f.call('speak_narration', {
        synthesize: true,
        items: [{ clipId: 'vo-1', text }],
        voice: 'A',
        speed: 1,
        ...extra,
      }),
    );
  const original = await run();
  const pending = await run();
  expect(pending).toMatchObject({
    card: original.card,
    durationSecByClip: original.durationSecByClip,
    message: expect.stringContaining('已复用现有同参数录音'),
  });
  expect((await f.outline()).pendingCardCount).toBe(1);
  await f.review(original.card.cardId, 'accept');
  const before = f.manifest();
  const accepted = await run();
  expect(accepted).toMatchObject({
    card: { status: 'accepted', cardId: original.card.cardId },
    durationSecByClip: { 'vo-1': 2 },
    message: expect.stringContaining('未重复建卡'),
  });
  expect(f.manifest()).toBe(before);
  expect((await f.outline()).pendingCardCount).toBe(0);
  expect(f.synthesizer).toHaveBeenCalledTimes(1);
  for (const args of [{ text: '今天好。' }, { voice: 'B' }, { speed: 1.2 }]) {
    const next = await run(args);
    expect(next.card.status).toBe('pending');
    expect(next.card.cardId).not.toBe(original.card.cardId);
    await f.review(next.card.cardId, 'reject');
  }
  expect(f.synthesizer).toHaveBeenCalledTimes(4);
});

it('批量重复配音复用原卡与实测词表，实际同步主画仍须产生新卡', async () => {
  const f = await openWork();
  await f.command([
    add('main', clip('main1', primitive, 0, 60_000)),
    add('main', clip('main2', primitive, 60_000, 120_000)),
    narration('v1', '第一句。', 0, 60_000),
    narration('v2', '第二句。', 60_000, 120_000),
  ]);
  const run = async (syncVisualTrack: boolean) =>
    VideoToolSchemas.speak_narration.output.parse(
      await f.call('speak_narration', {
        synthesize: true,
        clipIds: ['v1', 'v2'],
        syncVisualTrack,
      }),
    );
  const first = await run(false);
  expect(await run(false)).toMatchObject({
    card: first.card,
    durationSecByClip: first.durationSecByClip,
    message: expect.stringContaining('已复用'),
  });
  const changed = await run(true);
  expect(changed.visualSynced).toBe(true);
  expect(changed.card.cardId).not.toBe(first.card.cardId);
  await f.review(changed.card.cardId, 'reject');
  await f.review(first.card.cardId, 'accept');
  const accepted = await run(false);
  expect(accepted.card).toMatchObject({ status: 'accepted', cardId: first.card.cardId });
  expect(accepted.message).toContain('未重复建卡');
  expect(f.synthesizer).toHaveBeenCalledTimes(2);
});
it('不同对话不共用待审卡，已拒绝的卡不能被复用', async () => {
  const f = await openWork();
  await f.command(narration('voice', '一段。', 0, 60_000));
  const run = () => f.call('speak_narration', { synthesize: true, clipIds: ['voice'] });
  const first = await run();
  await f.newConversation();
  const second = await run();
  expect(second.card.cardId).not.toBe(first.card.cardId);
  await f.review(second.card.cardId, 'reject');
  expect((await run()).card.cardId).not.toBe(second.card.cardId);
});

it('自动接受后同档录音直接复用，切换配置档即使返回完全相同的 WAV 也必须重配', async () => {
  const f = await openWork('auto_accept_edits');
  await f.command(narration('voice', '测试。', 0, 60_000));
  const profiles = vi
    .spyOn(SpeechService.prototype, 'narrationOptions')
    .mockImplementation(({ profileId }, signal) => ({
      options: {
        signal,
        profile: { id: profileId ?? 'first', name: '测试', driver: 'openai_compat', enabled: true },
      },
      synthesizer: f.synthesizer,
    }));
  try {
    const run = async (profileId: string) =>
      VideoToolSchemas.speak_narration.output.parse(
        await f.call('speak_narration', { synthesize: true, clipIds: ['voice'], profileId }),
      );
    const first = await run('first');
    expect(first.card.status).toBe('accepted');
    expect((await run('first')).card.cardId).toBe(first.card.cardId);
    const second = await run('second');
    expect(second.card.cardId).not.toBe(first.card.cardId);
    expect((await run('second')).card.cardId).toBe(second.card.cardId);
    expect(f.synthesizer).toHaveBeenCalledTimes(2);
    expect(f.work().tracks.flatMap((t) => t.clips)[0]?.takes).toHaveLength(3);
  } finally {
    profiles.mockRestore();
  }
});

it('旧待审音频缺失时不阻断重配，自动回退重新合成新卡', async () => {
  const f = await openWork();
  await f.command(narration('voice', '测试缺失回退。', 0, 60_000));
  const run = async () =>
    VideoToolSchemas.speak_narration.output.parse(
      await f.call('speak_narration', { synthesize: true, clipIds: ['voice'] }),
    );
  const first = await run();
  rmSync(join(f.directory, '.linetest/pending-audio'), { recursive: true, force: true });
  rmSync(join(f.directory, '.linetest/tts-cache'), { recursive: true, force: true });
  const second = await run();
  expect(second.card.cardId).not.toBe(first.card.cardId);
  expect(f.synthesizer).toHaveBeenCalledTimes(2);
});

it('同一片段已有录音后微调字数差 ≤ 3 字时报告实际字数差并回传单句实测时长', async () => {
  const f = await openWork('auto_accept_edits');
  await f.command(narration('vo-1', '向量检索只比意思像不像，三句话分躺三个文档。', 0, 60_000));
  const first = VideoToolSchemas.speak_narration.output.parse(
    await f.call('speak_narration', { synthesize: true, clipIds: ['vo-1'] }),
  );
  expect(first.durationSecByClip?.['vo-1']).toBe(2);
  expect(first.message).toBeUndefined();
  const micro = VideoToolSchemas.speak_narration.output.parse(
    await f.call('speak_narration', {
      synthesize: true,
      items: [
        { clipId: 'vo-1', text: '向量检索只比意思像不像，三句话却在三个文档。', title: '微调版' },
      ],
    }),
  );
  expect(micro.durationSecByClip?.['vo-1']).toBe(2);
  expect(micro.message).toContain('本次正文 20 字，与上一版（20 字）仅差 0 字');
  const trimmed = VideoToolSchemas.speak_narration.output.parse(
    await f.call('speak_narration', {
      synthesize: true,
      items: [{ clipId: 'vo-1', text: '向量检索只比意思像不像。', title: '精简版' }],
    }),
  );
  expect(trimmed.message).toBeUndefined();
});
