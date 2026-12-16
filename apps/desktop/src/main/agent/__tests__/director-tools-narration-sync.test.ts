import assert from 'node:assert/strict';
import { expect, it, vi } from 'vitest';
import { BatchNarration, SingleNarration } from '@linetest/contracts';
import { SpeechRecognitionService } from '../../domains/speech/recognition/speech-recognition.js';
import {
  add,
  alignedWords,
  clip,
  localRecognition,
  narration,
  openWork,
  primitive,
  recognitionReply,
  recordedVoice,
  wave,
} from './director-tools-harness.js';

it('导演对齐口播只提交一张待审卡，列出长停顿，接受后替换占位稿并写入词时间', async () => {
  const f = await openWork('auto_accept_edits');
  const voice = await recordedVoice(f);
  await f.host.dispatch({ type: 'save_speech_recognition', config: localRecognition });
  const asr = vi
    .spyOn(SpeechRecognitionService.prototype, 'transcribe')
    .mockResolvedValue(recognitionReply);
  try {
    const before = f.manifest();
    const { card } = await f.call('propose_narration', {
      mode: 'align',
      clipId: voice.id,
      detectSilences: true,
    });
    expect(card.status).toBe('pending');
    expect(card.commands.map((c) => c.type)).toEqual(['add_take', 'switch_take']);
    expect(card.summary).toContain('长停顿：0.50–1.50 秒');
    expect(asr).toHaveBeenCalledTimes(1);
    expect(f.manifest()).toBe(before);
    expect((await f.call('get_work_outline', {})).pendingCardCount).toBe(1);
    await f.review(card.cardId, 'accept');
    const work = f.work();
    const after = work.tracks.find((track) => track.kind === 'voice')?.clips[0];
    assert(after);
    expect(after.range).toEqual(voice.range);
    expect(work.assets).toHaveLength(1);
    expect(after.takes.find((take) => take.id === after.activeTakeId)?.payload).toMatchObject({
      kind: 'narration',
      text: '你好世界',
      assetId: work.assets[0]?.id,
      words: alignedWords,
    });
  } finally {
    asr.mockRestore();
  }
});

it('导演对齐保留已有文案、双语副行与同词锚点，仅填充空文案', async () => {
  const f = await openWork();
  await recordedVoice(f);
  const assetId = f.work().assets[0]?.id;
  assert(assetId);
  await f.host.dispatch({ type: 'save_speech_recognition', config: localRecognition });
  const asr = vi
    .spyOn(SpeechRecognitionService.prototype, 'transcribe')
    .mockResolvedValue(recognitionReply);
  try {
    for (const [i, text] of ['**你好**，世界！', ''].entries()) {
      const clipId = 'voice-' + i;
      const payload = {
        kind: 'narration',
        assetId,
        text,
        secondaryText: 'Hello world!',
        words: [{ id: 'keep', text: '你好', startTick: 10, endTick: 100 }],
      };
      await f.command(
        add('voice', clip(clipId, payload, 180_000 + i * 120_000, 300_000 + i * 120_000)),
      );
      const { card } = await f.call('propose_narration', { mode: 'align', clipId });
      expect(card.summary).not.toContain('长停顿');
      expect(card.commands[0]).toMatchObject({
        type: 'add_take',
        take: {
          payload: {
            ...payload,
            text: text || '你好世界',
            words: [{ ...alignedWords[0], id: 'keep' }, alignedWords[1]],
          },
        },
      });
    }
  } finally {
    asr.mockRestore();
  }
});

it('导演对齐拒绝无音频、非旁白、定稿、未配置与云端请求，识别失败不出卡', async () => {
  const f = await openWork();
  const voice = await recordedVoice(f);
  const assetId = f.work().assets[0]?.id;
  assert(assetId);
  await f.command([
    add('audio', clip('media', { kind: 'media', assetId, stream: 'audio' }, 0, 120_000)),
    narration('silent', '字幕', 180_000, 240_000),
    add('main', clip('scene', primitive, 0, 60_000)),
  ]);
  const asr = vi
    .spyOn(SpeechRecognitionService.prototype, 'transcribe')
    .mockRejectedValue(new Error('模拟识别失败'));
  const align = (clipId = voice.id) => f.call('propose_narration', { mode: 'align', clipId });
  try {
    await expect(align('silent')).rejects.toThrow('片段未关联录音素材');
    await expect(align('scene')).rejects.toThrow('旁白片段');
    await expect(align('media')).rejects.toThrow('旁白片段');
    await expect(align()).rejects.toThrow('请先配置语音识别服务');
    await f.host.dispatch({
      type: 'configure_plugin',
      pluginId: 'openai_speech',
      enabled: true,
      settings: { baseUrl: 'https://asr.example.test', apiKey: 'synthetic-only' },
    });
    await expect(align()).rejects.toThrow('这段口播需要发到云端识别，需先请用户确认');
    await f.host.dispatch({ type: 'save_speech_recognition', config: localRecognition });
    await f.command({ type: 'lock_clip', clipId: voice.id });
    await expect(align()).rejects.toThrow('片段受定稿锁保护，无法对齐或粗剪');
    expect(asr).not.toHaveBeenCalled();
    await f.command({ type: 'unlock_clip', clipId: voice.id });
    await expect(align()).rejects.toThrow('模拟识别失败');
    asr.mockResolvedValueOnce({ protocol: 'linetest-asr/1', segments: [] });
    await expect(align()).rejects.toThrow('未识别到片段范围内的词');
    asr.mockImplementationOnce(async () => {
      await f.command({ type: 'set_aspect_ratio', aspectRatio: '9:16' });
      return recognitionReply;
    });
    await expect(align()).rejects.toThrow('识别期间作品已修改');
    expect((await f.call('get_work_outline', {})).pendingCardCount).toBe(0);
  } finally {
    asr.mockRestore();
  }
});

it('批量配音支持 textsByClip 多句改稿及单句同步主画，多句混传单句字段仍拒绝', async () => {
  const f = await openWork();
  await f.command([
    narration('voice', '初稿', 0, 60_000),
    narration('second', '第二句', 60_000, 120_000),
  ]);
  for (const args of [{ text: '重读' }, { clipIds: ['voice', 'second'], text: '重读' }]) {
    await expect(f.call('propose_narration', { mode: 'synthesize', ...args })).rejects.toThrow(
      '仅适用于单句配音',
    );
  }
  const single = SingleNarration.output.parse(
    await f.call('propose_narration', {
      mode: 'synthesize',
      clipIds: ['voice'],
      text: '重读',
      takeLabel: '新录音',
    }),
  );
  expect(single.card.commands).toContainEqual(
    expect.objectContaining({
      type: 'add_take',
      take: expect.objectContaining({
        label: '新录音',
        payload: expect.objectContaining({ text: '重读' }),
      }),
    }),
  );
  const singleWithSync = await f.call('propose_narration', {
    mode: 'synthesize',
    clipIds: ['voice'],
    syncVisualTrack: false,
    text: '同步重读',
    takeLabel: '同步版',
  });
  expect(singleWithSync.card.commands).toContainEqual(
    expect.objectContaining({
      type: 'add_take',
      clipId: 'voice',
      take: expect.objectContaining({
        label: '同步版',
        payload: expect.objectContaining({ text: '同步重读' }),
      }),
    }),
  );
  const batchEdited = BatchNarration.output.parse(
    await f.call('propose_narration', {
      mode: 'synthesize',
      textsByClip: { voice: '改写第一句', second: '改写第二句' },
      syncVisualTrack: false,
    }),
  );
  expect(batchEdited.synthesizedClipIds).toEqual(['voice', 'second']);
  expect(batchEdited.card.commands).toContainEqual(
    expect.objectContaining({
      type: 'add_take',
      clipId: 'second',
      take: expect.objectContaining({
        payload: expect.objectContaining({ text: '改写第二句' }),
      }),
    }),
  );
});

it('批量配音保留旧稿，逐句排时并同步主画，只提交一张可撤销的卡', async () => {
  const f = await openWork();
  await f.command([
    add('main', clip('first', primitive, 0, 60_000)),
    add('main', clip('second', primitive, 60_000, 120_000)),
    add('main', clip('tail', primitive, 120_000, 180_000)),
    narration('a', '**SQL**。', 0, 60_000),
    narration('b', '第二句。', 60_000, 120_000),
    { type: 'set_pronunciation_dict', rules: [{ id: 'sql', term: 'SQL', reading: '读法' }] },
  ]);
  const before = f.manifest();
  const beforeUndo = f.host.getSnapshot().undoCount;
  const result = BatchNarration.output.parse(
    await f.call('propose_narration', {
      mode: 'synthesize',
      clipIds: ['b', 'a'],
      syncVisualTrack: true,
    }),
  );
  expect(result).toMatchObject({
    card: { status: 'pending' },
    synthesizedClipIds: ['a', 'b'],
    durationByClip: { a: 120_000, b: 120_000 },
    visualSynced: true,
  });
  expect(f.synthesizer.mock.calls.map(([text]) => text)).toEqual(['读法。', '第二句。']);
  expect(f.manifest()).toBe(before);
  expect(f.host.getSnapshot().undoCount).toBe(beforeUndo);
  await f.review(result.card.cardId, 'preview');
  const now = f.host.getSnapshot().view;
  expect(now.status).toBe('preview');
  if (now.status !== 'preview') throw Error('缺少待审卡投影');
  const pendingAsset = now.work.assets[0];
  if (!pendingAsset) throw Error('待审配音未关联音频');
  const { bytes } = await f.host.readAsset(pendingAsset.id);
  expect(Buffer.from(bytes).includes('ignored-tail')).toBe(false);
  await f.review(result.card.cardId, 'accept');
  expect(
    f
      .work()
      .tracks.find(({ id }) => id === 'main')
      ?.clips.map(({ range }) => range),
  ).toEqual([
    { startTick: 0, endTick: 120_000 },
    { startTick: 120_000, endTick: 240_000 },
    { startTick: 240_000, endTick: 300_000 },
  ]);
  const voices = f.work().tracks.find(({ id }) => id === 'voice')?.clips ?? [];
  expect(voices.map(({ range }) => range)).toEqual([
    { startTick: 0, endTick: 120_000 },
    { startTick: 120_000, endTick: 240_000 },
  ]);
  expect(voices[0]?.takes).toMatchObject([
    { id: 'old', payload: { text: '**SQL**。', words: [] } },
    {
      payload: {
        text: '**SQL**。',
        words: [
          { text: 'SQL', startTick: 0 },
          { text: '。', endTick: 120_000 },
        ],
        assetId: pendingAsset.id,
      },
    },
  ]);
  expect(f.host.getSnapshot().undoCount).toBe(beforeUndo + 1);
  await f.host.dispatch({ type: 'undo' });
  expect(f.manifest()).toBe(before);
});

it('批量配音真实 WAV 短于占位时，ripple 收拢空白并同步收缩主画、叠加轨与转场，compress_gaps 保持总长', async () => {
  const f = await openWork();
  const sec = (s: number) => Math.round(s * 60_000);
  const transition = {
    id: 'fade-1-2',
    fromClipId: 'shot-1',
    toClipId: 'shot-2',
    kind: 'fade' as const,
    durationTicks: sec(0.4),
  };
  await f.command([
    add('main', clip('shot-1', primitive, sec(0), sec(6))),
    add('main', clip('shot-2', primitive, sec(5.6), sec(11.6))),
    add('main', clip('shot-3', primitive, sec(11.6), sec(17.6))),
    add('main', clip('outro', primitive, sec(17.6), sec(20.6))),
    { type: 'add_transition', transition },
    narration('v1', '第一句短配音。', sec(0), sec(5.6)),
    narration('v2', '第二句短配音。', sec(6), sec(11.1)),
    narration('v3', '第三句短配音。', sec(11.6), sec(17.6)),
    add('overlay', clip('ov-shot2', primitive, sec(7), sec(9))),
    add('overlay', clip('ov-watermark', primitive, sec(0), sec(20.6))),
    { type: 'add_track', track: { id: 'bgm', kind: 'audio', title: '底乐' } },
    add('bgm', clip('bgm-bed', primitive, sec(0), sec(20.6))),
  ]);
  const durationsByText: Record<string, number> = {
    '第一句短配音。': 3.6,
    '第二句短配音。': 3.1,
    '第三句短配音。': 4.0,
  };
  f.synthesizer.mockImplementation(async (text: string) =>
    wave((text.codePointAt(0) ?? 0) % 32_768, durationsByText[text] ?? 2),
  );

  // 先验证 compress_gaps：旁白各自缩短但后段不前移，主画不收缩以保持总长，拒绝后恢复原状
  const before = f.manifest();
  const compress = BatchNarration.output.parse(
    await f.call('propose_narration', {
      mode: 'synthesize',
      clipIds: ['v1', 'v2', 'v3'],
      retimeStrategy: 'compress_gaps',
      syncVisualTrack: true,
    }),
  );
  expect(compress).toMatchObject({
    card: { status: 'pending' },
    synthesizedClipIds: ['v1', 'v2', 'v3'],
    durationByClip: { v1: sec(3.6), v2: sec(3.1), v3: sec(4) },
    visualSynced: false,
  });
  await f.review(compress.card.cardId, 'preview');
  const compressView = f.host.getSnapshot().view;
  expect(compressView.status).toBe('preview');
  if (compressView.status !== 'preview') throw Error('缺少 compress_gaps 投影');
  expect(
    compressView.work.tracks
      .find(({ id }) => id === 'voice')
      ?.clips.map(({ id, range }) => [id, range.startTick, range.endTick]),
  ).toEqual([
    ['v1', sec(0), sec(3.6)],
    ['v2', sec(6), sec(9.1)],
    ['v3', sec(11.6), sec(15.6)],
  ]);
  await f.review(compress.card.cardId, 'reject');
  expect(f.manifest()).toBe(before);

  // 再验证默认 ripple + syncVisualTrack: true：单卡收拢空白并同步收缩主画与所属叠加轨
  const beforeUndo = f.host.getSnapshot().undoCount;
  const result = BatchNarration.output.parse(
    await f.call('propose_narration', {
      mode: 'synthesize',
      clipIds: ['v1', 'v2', 'v3'],
      retimeStrategy: 'ripple',
      syncVisualTrack: true,
    }),
  );
  expect(result).toMatchObject({
    card: { status: 'pending' },
    synthesizedClipIds: ['v1', 'v2', 'v3'],
    durationByClip: { v1: sec(3.6), v2: sec(3.1), v3: sec(4) },
    visualSynced: true,
  });
  expect(f.manifest()).toBe(before);

  await f.review(result.card.cardId, 'accept');
  const accepted = f.work();
  const rangesOf = (trackId: string) =>
    accepted.tracks
      .find(({ id }) => id === trackId)
      ?.clips.map(({ id, range }) => [id, range.startTick, range.endTick]);
  expect(rangesOf('voice')).toEqual([
    ['v1', sec(0), sec(3.6)],
    ['v2', sec(4), sec(7.1)],
    ['v3', sec(7.6), sec(11.6)],
  ]);
  expect(rangesOf('main')).toEqual([
    ['shot-1', sec(0), sec(4)],
    ['shot-2', sec(3.6), sec(7.6)],
    ['shot-3', sec(7.6), sec(11.6)],
    ['outro', sec(11.6), sec(14.6)],
  ]);
  expect(rangesOf('overlay')).toEqual([
    ['ov-shot2', sec(5), sec(7)],
    ['ov-watermark', sec(0), sec(14.6)],
  ]);
  expect(rangesOf('bgm')).toEqual([['bgm-bed', sec(0), sec(14.6)]]);
  expect(accepted.transitions).toEqual([transition]);
  expect(f.host.getSnapshot().undoCount).toBe(beforeUndo + 1);
  await f.host.dispatch({ type: 'undo' });
  expect(f.manifest()).toBe(before);
});

it('主进程集成：原理模板完全遮挡主画放开动画钳位，返回点名标题、beatsNeedRealignDetails 与 occlusionRelaxedMainClipIds', async () => {
  const f = await openWork();
  const sec = (s: number) => Math.round(s * 60_000);
  const primitiveWithAction = (
    id: string,
    title: string,
    startSec: number,
    endSec: number,
    actionEndSec: number,
  ) => ({
    ...clip(
      id,
      {
        kind: 'primitive_scene',
        objects: [{ id: `${id}-box`, kind: 'callout_card', title, body: '说明' }],
        actions: [
          {
            id: `${id}-act`,
            targetId: `${id}-box`,
            kind: 'highlight',
            timing: { atTick: sec(actionEndSec - 0.5) },
            durationTicks: sec(0.5),
            params: {},
          },
        ],
      },
      sec(startSec),
      sec(endSec),
    ),
    title,
  });

  await f.command([
    // 第一幕被原理模板整幕覆盖；第二幕无叠加遮挡
    add('main', primitiveWithAction('m1-1', '第一幕 · 镜1 逐词生成', 0, 6.8, 3.5)),
    add('main', primitiveWithAction('m1-2', '第一幕 · 镜2 显存带宽', 6.8, 15.2, 6.7)),
    add('main', primitiveWithAction('m1-3', '第一幕 · 镜3 瓶颈根因', 15.2, 23.8, 7.2)),
    add('main', primitiveWithAction('m2-1', '第二幕 · 镜1 草稿模型', 23.8, 30.8, 5.0)),
    narration('n1-1', '短句一。', sec(0), sec(6.5)),
    narration('n1-2', '短句二。', sec(6.8), sec(14.9)),
    narration('n1-3', '短句三。', sec(15.2), sec(23.2)),
    narration('n2-1', '第二幕短句。', sec(23.8), sec(30.5)),
    add('overlay', {
      ...clip(
        'ov-act1',
        {
          kind: 'custom_scene',
          path: 'scenes/ov-act1.ts',
          runtime: 'canvas2d',
          templateId: 'principle_timeline_bars',
          props: {
            stages: [
              { at: 0, props: { title: '第一幕阶段一' } },
              { at: 7, props: { title: '第一幕阶段二', beats: [0.5, 2.0] } },
            ],
          },
        },
        sec(0),
        sec(23.8),
      ),
      title: '第一幕 · 逐词解码与显存带宽',
    }),
  ]);

  const durationsByText: Record<string, number> = {
    '短句一。': 3.0,
    '短句二。': 3.6,
    '短句三。': 3.0,
    '第二幕短句。': 3.2,
  };
  f.synthesizer.mockImplementation(async (text: string) =>
    wave((text.codePointAt(0) ?? 0) % 32_768, durationsByText[text] ?? 2),
  );

  const result = BatchNarration.output.parse(
    await f.call('propose_narration', {
      mode: 'synthesize',
      clipIds: ['n1-1', 'n1-2', 'n1-3', 'n2-1'],
      retimeStrategy: 'ripple',
      syncVisualTrack: true,
    }),
  );

  expect(result.visualSynced).toBe(true);
  // 第一幕 3 个被遮挡主画全部放开动画钳位，不进入 clampedMainClips
  expect(result.occlusionRelaxedMainClipIds).toEqual(['m1-1', 'm1-2', 'm1-3']);
  // 第二幕无遮挡主画仍按动画钳位并带标题
  expect(result.clampedMainClips).toEqual([
    expect.objectContaining({
      clipId: 'm2-1',
      title: '第二幕 · 镜1 草稿模型',
      unappliedSeconds: 1.5,
    }),
  ]);
  // 第一幕叠加从 [0, 23.8] 缩至 [0, 10.8]（3.3 + 3.9 + 3.6 = 10.8s）
  expect(result.beatsNeedRealign).toEqual(['ov-act1']);
  expect(result.beatsNeedRealignDetails).toEqual([
    {
      clipId: 'ov-act1',
      title: '第一幕 · 逐词解码与显存带宽',
      trackId: 'overlay',
      templateId: 'principle_timeline_bars',
      startSeconds: 0,
      endSeconds: 10.8,
    },
  ]);
  // message 三段均点名片段标题
  expect(result.message).toContain(
    '「第二幕 · 镜1 草稿模型」（未收拢 1.50s，保护原语动画最晚动作时刻（5s），clipId m2-1）',
  );
  expect(result.message).toContain('「第一幕 · 镜1 逐词生成」（clipId m1-1）');
  expect(result.message).toContain('「第一幕 · 镜2 显存带宽」（clipId m1-2）');
  expect(result.message).toContain('「第一幕 · 镜3 瓶颈根因」（clipId m1-3）');
  expect(result.message).toContain(
    '「第一幕 · 逐词解码与显存带宽」（principle_timeline_bars，叠加层 0.00–10.80s，clipId ov-act1）',
  );
});
