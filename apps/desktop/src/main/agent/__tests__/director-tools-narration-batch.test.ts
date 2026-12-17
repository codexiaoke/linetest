import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { VideoToolSchemas, type Take, type WorkCommand } from '@linetest/contracts';
import { add, clip, narration, openWork, primitive, wave } from './director-tools-harness.js';

it('主进程集成：真实多幕短 WAV 批量配音时钳位防错位、整幕叠加/音效/底乐同步并上报时长钳位和节拍提示', async () => {
  const f = await openWork();
  const sec = (s: number) => Math.round(s * 60_000);
  const primitiveWithAction = (
    id: string,
    startSec: number,
    endSec: number,
    actionEndSec: number,
  ) =>
    clip(
      id,
      {
        kind: 'primitive_scene',
        objects: [{ id: `${id}-box`, kind: 'callout_card', title: id, body: '说明' }],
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
    );
  const templateOverlay = (
    id: string,
    startSec: number,
    endSec: number,
    props: Extract<Take['payload'], { kind: 'custom_scene' }>['props'],
  ) =>
    clip(
      id,
      {
        kind: 'custom_scene',
        path: `scenes/${id}.ts`,
        runtime: 'canvas2d',
        props,
      },
      sec(startSec),
      sec(endSec),
    );

  const bgmAsset = {
    id: 'bgm-asset',
    kind: 'audio' as const,
    sha256: 'b'.repeat(64),
    durationTicks: sec(16),
    licenseStatus: 'owned' as const,
    location: { kind: 'archived' as const, path: 'assets/bgm.wav' },
  };
  const sfxAsset = {
    id: 'sfx-asset',
    kind: 'audio' as const,
    sha256: 'c'.repeat(64),
    durationTicks: sec(1),
    licenseStatus: 'owned' as const,
    location: { kind: 'archived' as const, path: 'assets/sfx.wav' },
  };

  await f.command([
    { type: 'register_asset', asset: bgmAsset },
    { type: 'register_asset', asset: sfxAsset },
    // 第一幕（3 主画含动作：分别钳位于 3.5s / 6.7s / 7.2s）+ 第二幕（2 主画）
    add('main', primitiveWithAction('m1-1', 0, 6.8, 3.5)),
    add('main', primitiveWithAction('m1-2', 6.8, 15.2, 6.7)),
    add('main', primitiveWithAction('m1-3', 15.2, 23.8, 7.2)),
    add('main', primitiveWithAction('m2-1', 23.8, 30.8, 4.0)),
    add('main', primitiveWithAction('m2-2', 30.8, 40.6, 5.0)),
    narration('n1-1', '短句一。', sec(0), sec(6.5)),
    narration('n1-2', '短句二。', sec(6.8), sec(14.9)),
    narration('n1-3', '短句三。', sec(15.2), sec(23.2)),
    narration('n2-1', '第二幕第一句。', sec(23.8), sec(30.5)),
    narration('n2-2', '第二幕第二句。', sec(30.8), sec(40.0)),
    add(
      'overlay',
      templateOverlay('ov-act1', 0, 23.8, {
        stages: [
          { at: 0, props: { title: '第一幕阶段一' } },
          { at: 7, props: { title: '第一幕阶段二', beats: [0.5, 2.0] } },
        ],
      }),
    ),
    add(
      'overlay',
      templateOverlay('ov-act2', 23.8, 40.6, {
        title: '第二幕',
        beats: [0.5, 3.0],
      }),
    ),
    add('overlay', clip('ov-watermark', primitive, sec(0), sec(40.6))),
    { type: 'add_track', track: { id: 'bgm', kind: 'audio', title: '底乐' } },
    add('bgm', {
      ...clip(
        'bgm-full',
        {
          kind: 'media',
          assetId: bgmAsset.id,
          stream: 'audio',
          playback: { mode: 'play', speed: 1, reverse: false, loop: true },
        },
        sec(0),
        sec(40.6),
      ),
      effects: [
        {
          id: 'bgm-gain',
          kind: 'gain',
          range: { startTick: 0, endTick: sec(40.6) },
          gainDb: -20,
          fadeInTicks: sec(0.5),
          fadeOutTicks: sec(1.0),
        },
      ],
    }),
    { type: 'add_track', track: { id: 'sfx', kind: 'audio', title: '音效' } },
    add(
      'sfx',
      clip(
        'sfx-act1-tail',
        { kind: 'media', assetId: sfxAsset.id, stream: 'audio' },
        sec(23.4),
        sec(23.6),
      ),
    ),
    add(
      'sfx',
      clip(
        'sfx-act2',
        { kind: 'media', assetId: sfxAsset.id, stream: 'audio' },
        sec(40.0),
        sec(40.3),
      ),
    ),
  ]);

  const durationsByText: Record<string, number> = {
    '短句一。': 3.0,
    '短句二。': 3.6,
    '短句三。': 3.0,
  };
  f.synthesizer.mockImplementation(async (text: string) =>
    wave((text.codePointAt(0) ?? 0) % 32_768, durationsByText[text] ?? 2),
  );

  const before = f.manifest();
  const result = VideoToolSchemas.speak_narration.output.parse(
    await f.call('speak_narration', {
      synthesize: true,
      clipIds: ['n1-1', 'n1-2', 'n1-3'],
      retimeStrategy: 'ripple',
      syncVisualTrack: true,
    }),
  );

  expect(result.card.status).toBe('pending');
  expect(result.visualSynced).toBe(true);
  expect(result.clampedMainClips).toEqual([
    expect.objectContaining({
      clipId: 'm1-1',
      requestedTicks: sec(3.5),
      appliedTicks: sec(3.3),
      unappliedSeconds: 0.2,
    }),
    expect.objectContaining({
      clipId: 'm1-2',
      requestedTicks: sec(4.5),
      appliedTicks: sec(1.7),
      unappliedSeconds: 2.8,
    }),
    expect.objectContaining({
      clipId: 'm1-3',
      requestedTicks: sec(5.0),
      appliedTicks: sec(1.4),
      unappliedSeconds: 3.6,
    }),
  ]);

  expect(result.message).toContain('m1-1');
  expect(result.message).toContain('ov-act1');
  // 卡片内包含主画收缩/移动、旁白回退、叠加轨、音效与底乐裁尾命令
  expect(result.card.commands.some((c) => c.type === 'trim_clip' && c.clipId === 'bgm-full')).toBe(
    true,
  );
  expect(result.card.commands.some((c) => c.type === 'trim_clip' && c.clipId === 'ov-act1')).toBe(
    true,
  );
  expect(
    result.card.commands.some((c) => c.type === 'move_clip' && c.clipId === 'sfx-act1-tail'),
  ).toBe(true);

  await f.review(result.card.cardId, 'accept');
  const accepted = f.work();
  const rangesOf = (trackId: string) =>
    accepted.tracks
      .find(({ id }) => id === trackId)
      ?.clips.map(({ id, range }) => [id, range.startTick, range.endTick]);

  // 第一幕共缩 6.4s（23.8s -> 17.4s），新片尾 34.2s（40.6 - 6.4）
  expect(rangesOf('main')).toEqual([
    ['m1-1', sec(0), sec(3.5)],
    ['m1-2', sec(3.5), sec(10.2)],
    ['m1-3', sec(10.2), sec(17.4)],
    ['m2-1', sec(17.4), sec(24.4)],
    ['m2-2', sec(24.4), sec(34.2)],
  ]);
  // 旁白起点与每个主画起点严格一一对齐，零漂移
  expect(rangesOf('voice')).toEqual([
    ['n1-1', sec(0), sec(3.0)],
    ['n1-2', sec(3.5), sec(7.1)],
    ['n1-3', sec(10.2), sec(13.2)],
    ['n2-1', sec(17.4), sec(24.1)],
    ['n2-2', sec(24.4), sec(33.6)],
  ]);
  expect(rangesOf('overlay')).toEqual([
    ['ov-act1', sec(0), sec(17.4)],
    ['ov-act2', sec(17.4), sec(34.2)],
    ['ov-watermark', sec(0), sec(34.2)],
  ]);
  expect(rangesOf('bgm')).toEqual([['bgm-full', sec(0), sec(34.2)]]);
  const bgmAfter = accepted.tracks.find(({ id }) => id === 'bgm')?.clips[0];
  expect(bgmAfter?.effects[0]).toMatchObject({
    kind: 'gain',
    range: { startTick: 0, endTick: sec(34.2) },
    fadeInTicks: sec(0.5),
    fadeOutTicks: sec(1.0),
  });
  expect(rangesOf('sfx')).toEqual([
    ['sfx-act1-tail', sec(17.2), sec(17.4)],
    ['sfx-act2', sec(33.6), sec(33.9)],
  ]);

  // 全片新片尾时长严格为 34.2s，单次撤销恢复原状
  const filmEnd = Math.max(...accepted.tracks.flatMap((t) => t.clips.map((c) => c.range.endTick)));
  expect(filmEnd).toBe(sec(34.2));
  await f.host.dispatch({ type: 'undo' });
  expect(f.manifest()).toBe(before);
});

it.each(['auto', 'full_access'] as const)('%s 单句配音自动接受并可撤销', async (mode) => {
  const f = await openWork(mode);
  await f.command(narration('solo', '自动配音。', 0, 60_000));
  const before = f.manifest();
  const undoCount = f.host.getSnapshot().undoCount;
  const { card } = VideoToolSchemas.speak_narration.output.parse(
    await f.call('speak_narration', { synthesize: true, clipIds: ['solo'] }),
  );
  expect(card.status).toBe('accepted');
  expect(f.work().assets).toHaveLength(1);
  expect(f.host.getSnapshot().undoCount).toBe(undoCount + 1);
  await f.host.dispatch({ type: 'undo' });
  expect(f.manifest()).toBe(before);
});

it.each(['switch', 'trim', 'move'] as const)(
  '批量配音卡拒绝覆盖制卡后人工改动（%s）',
  async (operation) => {
    const f = await openWork();
    const first = clip(
      'voice-first',
      { kind: 'narration', text: '第一句。', words: [] },
      0,
      60_000,
    );
    const alternate = {
      id: 'manual',
      label: '人工候选',
      payload: { kind: 'narration' as const, text: '第一句。', words: [] },
    };
    await f.command([
      add('voice', { ...first, takes: [...first.takes, alternate] }),
      narration('voice-second', '第二句。', 60_000, 120_000),
      add('main', clip('visual', primitive, 0, 60_000)),
      add('main', clip('tail', primitive, 60_000, 120_000)),
    ]);
    const { card } = VideoToolSchemas.speak_narration.output.parse(
      await f.call('speak_narration', {
        synthesize: true,
        syncVisualTrack: true,
        clipIds: ['voice-first'],
      }),
    );
    const change: Record<typeof operation, WorkCommand> = {
      switch: { type: 'switch_take', clipId: 'voice-first', takeId: 'manual' },
      trim: {
        type: 'trim_clip',
        clipId: 'voice-second',
        range: { startTick: 60_000, endTick: 100_000 },
      },
      move: { type: 'move_clip', clipId: 'visual', trackId: 'main', startTick: 4_000 },
    };
    await f.command(change[operation]);
    const before = f.manifest();
    await expect(
      f.call('preview_canvas', {
        aspectRatio: '16:9',
        atSec: [0 / 30],
        cardId: card.cardId,
      }),
    ).rejects.toThrow('旁白原稿或时间轴已变更');
    for (const action of ['preview', 'accept'] as const) {
      await expect(f.review(card.cardId, action)).rejects.toThrow('旁白原稿或时间轴已变更');
    }
    expect(f.manifest()).toBe(before);
  },
);

it('批量配音拒绝造成片段、特效或原语动作的跨轨词锚失效', async () => {
  const f = await openWork();
  const word = (id: string, text: string, startTick: number) => ({
    id,
    text,
    startTick,
    endTick: startTick + 1_000,
  });
  const anchor = (cueId: string) => ({ targetClipId: 'voice', cueId, offsetTicks: 0 });
  await f.command([
    add(
      'voice',
      clip(
        'voice',
        {
          kind: 'narration',
          text: '新文本。',
          words: [
            word('lost-clip', '旧片段', 1_000),
            word('lost-fx', '旧特效', 2_000),
            word('lost-action', '旧动作', 3_000),
          ],
        },
        0,
        60_000,
      ),
    ),
    add('overlay', clip('anchored-clip', primitive, 0, 30_000, { anchor: anchor('lost-clip') })),
    add(
      'overlay',
      clip('with-effect', primitive, 0, 30_000, {
        effects: [
          {
            id: 'focus',
            kind: 'focus',
            region: { x: 0, y: 0, width: 1, height: 1 },
            range: { startTick: 0, endTick: 1_000 },
            dim: 0.5,
            anchor: anchor('lost-fx'),
          },
        ],
      }),
    ),
    add(
      'overlay',
      clip(
        'with-action',
        {
          ...primitive,
          actions: [
            {
              id: 'highlight',
              targetId: 'note',
              kind: 'highlight',
              timing: { anchor: anchor('lost-action') },
              durationTicks: 1_000,
            },
          ],
        },
        0,
        30_000,
      ),
    ),
    add(
      'overlay',
      clip('already-unresolved', primitive, 0, 30_000, { anchor: anchor('already-missing') }),
    ),
  ]);
  const before = f.manifest();
  await expect(
    f.call('speak_narration', { synthesize: true, syncVisualTrack: false }),
  ).rejects.toThrow(
    /anchored-clip（词锚 lost-clip）.*with-effect（词锚 lost-fx）.*with-action（词锚 lost-action）/u,
  );
  expect(f.manifest()).toBe(before);
  expect(existsSync(join(f.directory, '.linetest/pending-audio'))).toBe(false);
});

it('批量合成首句失败未留下待审 WAV；中途部分失败保留已完成句子的修改卡并在接受时归档', async () => {
  const f = await openWork();
  await f.command([
    narration('a', '第一句。', 0, 60_000),
    narration('b', '第二句。', 60_000, 120_000),
  ]);
  const original = f.manifest();
  const pending = join(f.directory, '.linetest/pending-audio');
  f.synthesizer.mockRejectedValueOnce(new Error('首句合成失败'));
  await expect(f.call('speak_narration', { synthesize: true })).rejects.toThrow(
    '已完成 0 句，失败 1 句：a（首句合成失败）',
  );
  expect(existsSync(pending)).toBe(false);
  expect(f.manifest()).toBe(original);

  // 首句成功、第二句失败时保留第一句并产出待审修改卡，同时返回失败句子与原因。
  f.synthesizer.mockResolvedValueOnce(wave(12)).mockRejectedValueOnce(new Error('第二句合成失败'));
  const partial = VideoToolSchemas.speak_narration.output.parse(
    await f.call('speak_narration', { synthesize: true }),
  );
  expect(partial.synthesizedClipIds).toEqual(['a']);
  expect(partial.failedClips).toEqual([{ clipId: 'b', reason: '第二句合成失败' }]);
  expect(partial.message).toContain('已完成 1 句，失败 1 句：b（第二句合成失败）');
  expect(readdirSync(pending)).toHaveLength(1);
  expect(readdirSync(join(f.directory, 'assets')).sort()).toEqual(['captures', 'generated']);
  await f.review(partial.card.cardId, 'accept');
  expect(readdirSync(pending)).toEqual([]);
  expect(f.work().assets).toHaveLength(1);

  // 接受第一句后再次不传 clipIds，默认自动续配剩余未配音的第二句。
  const rest = VideoToolSchemas.speak_narration.output.parse(
    await f.call('speak_narration', { synthesize: true }),
  );
  expect(rest.synthesizedClipIds).toEqual(['b']);
  expect(rest.failedClips).toBeUndefined();
  await f.review(rest.card.cardId, 'accept');
  expect(readdirSync(pending)).toEqual([]);
  const assets = f.work().assets;
  expect(assets).toHaveLength(2);
  for (const { location } of assets) {
    expect(location.kind).toBe('archived');
    expect(existsSync(join(f.directory, location.path))).toBe(true);
  }
});

it('批量配音默认先补缺，全部有声后重配，定稿锁拦截主画和旁白', async () => {
  const f = await openWork();
  await f.command([
    add(
      'main',
      clip('locked-main', primitive, 0, 60_000, { locks: { locked: true, elementIds: [] } }),
    ),
    narration('a', '第一句。', 0, 60_000),
    narration('b', '第二句。', 120_000, 180_000),
    narration('locked-voice', '已定稿。', 480_000, 540_000),
    { type: 'lock_clip', clipId: 'locked-voice' },
  ]);
  const before = f.manifest();
  await expect(
    f.call('speak_narration', {
      synthesize: true,
      syncVisualTrack: true,
      clipIds: ['locked-voice'],
    }),
  ).rejects.toThrow('已定稿');
  expect(f.synthesizer).not.toHaveBeenCalled();
  await expect(f.call('speak_narration', { synthesize: true })).rejects.toThrow(
    '主画同步受定稿锁阻挡，请先解锁片段：locked-main',
  );
  expect(f.manifest()).toBe(before);
  expect((await f.outline()).pendingCardCount).toBe(0);
  const first = VideoToolSchemas.speak_narration.output.parse(
    await f.call('speak_narration', {
      synthesize: true,
      clipIds: ['a'],
      syncVisualTrack: false,
    }),
  );
  expect(first.visualSynced).toBe(false);
  await f.review(first.card.cardId, 'accept');
  const missing = VideoToolSchemas.speak_narration.output.parse(
    await f.call('speak_narration', { synthesize: true, syncVisualTrack: false }),
  );
  expect(missing.synthesizedClipIds).toEqual(['b']);
  await f.review(missing.card.cardId, 'accept');
  const redo = VideoToolSchemas.speak_narration.output.parse(
    await f.call('speak_narration', { synthesize: true, syncVisualTrack: false }),
  );
  expect(redo.synthesizedClipIds).toEqual(['a', 'b']);
  expect(f.synthesizer.mock.calls.map(([text]) => text)).toEqual(['第一句。', '第二句。']);
});

it('批量配音从工作台取消后停止后续合成，保留原稿且没有待审卡', async () => {
  const f = await openWork();
  await f.command([
    narration('a', '第一句。', 0, 60_000),
    narration('b', '第二句。', 120_000, 180_000),
  ]);
  const before = f.manifest();
  let finishVoice = () => {};
  const pendingVoice = new Promise<ReturnType<typeof wave>>((resolve) => {
    finishVoice = () => resolve(wave());
  });
  f.synthesizer.mockReturnValueOnce(pendingVoice);
  const result = f.call('speak_narration', { synthesize: true });
  const cancelled = expect(result).rejects.toThrow('任务已取消');
  try {
    await vi.waitFor(() => expect(f.synthesizer).toHaveBeenCalledTimes(1));
    const job = f.host.getSnapshot().jobs.find(({ state }) => state.status === 'running');
    if (!job) throw Error('缺少运行中的批量配音任务');
    await f.host.dispatch({ type: 'cancel_job', jobId: job.id });
    await cancelled;
  } finally {
    finishVoice();
  }
  expect((await f.outline()).pendingCardCount).toBe(0);
  expect(f.synthesizer).toHaveBeenCalledTimes(1);
  expect(f.manifest()).toBe(before);
});

it('携带情绪、音调与分句语速覆盖的批量与单句配音卡能通过配置基线核验并正常接受', async () => {
  const auto = await openWork('full_access');
  await auto.command([
    narration('n1', '软件删了怎么还在扣钱？', 0, 60_000),
    narration('n2', '快去检查自动续费。', 60_000, 120_000),
  ]);
  const batch = VideoToolSchemas.speak_narration.output.parse(
    await auto.call('speak_narration', {
      synthesize: true,
      speed: 1.15,
      emotion: 'calm',
      pitch: 1,
      items: [
        { clipId: 'n1', text: '软件删了怎么还在扣钱？', emotion: 'surprised', speed: 1.2 },
        { clipId: 'n2', text: '快去检查自动续费。', emotion: 'happy', speed: 1.15 },
      ],
    }),
  );
  expect(batch.card.status).toBe('accepted');
  expect(batch.synthesizedClipIds).toEqual(['n1', 'n2']);

  const reviewed = await openWork();
  await reviewed.command([
    narration('r1', '第一句带情绪。', 0, 60_000),
    narration('r2', '第二句提速。', 60_000, 120_000),
  ]);
  const pending = VideoToolSchemas.speak_narration.output.parse(
    await reviewed.call('speak_narration', {
      synthesize: true,
      items: [
        { clipId: 'r1', text: '第一句带情绪。', emotion: 'fearful', speed: 1.18 },
        { clipId: 'r2', text: '第二句提速。', emotion: 'happy', speed: 1.15 },
      ],
    }),
  );
  expect(pending.card.status).toBe('pending');
  await reviewed.review(pending.card.cardId, 'accept');
  const voiceClips = () => reviewed.work().tracks.find((t) => t.kind === 'voice')?.clips ?? [];
  expect(voiceClips().every((c) => c.takes.length === 2)).toBe(true);

  const single = VideoToolSchemas.speak_narration.output.parse(
    await reviewed.call('speak_narration', {
      synthesize: true,
      clipIds: ['r1'],
      speed: 1.2,
      emotion: 'surprised',
      pitch: 1,
    }),
  );
  expect(single.card.status).toBe('pending');
  await reviewed.review(single.card.cardId, 'accept');
  expect(voiceClips().find((c) => c.id === 'r1')?.takes).toHaveLength(3);
});
