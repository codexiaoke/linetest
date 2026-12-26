import { waitForVideo } from '../../__tests__/fixtures/director-export.js';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi, onTestFinished } from 'vitest';
import { SFX_PRESET_CATALOG, VideoToolSchemas, type WorkCommand } from '@linetest/contracts';
import * as composition from '../../domains/media/engine/shot-composition.js';
import { stripToolOutputImages } from '../acp/acp-stream-utils.js';
import { addAuthorizedFolder } from '../../domains/work/index.js';
import {
  fixtureComposition,
  testFfmpeg,
} from '../../__tests__/fixtures/asset-analysis-fixtures.js';
import {
  openAudioPreview,
  openWork,
  importScreenshot,
  png,
  wave,
  add,
  clip,
  primitive,
  narration,
} from './director-tools-harness.js';

function register(kind: 'audio' | 'video' | 'image'): WorkCommand {
  return {
    type: 'register_asset',
    asset: {
      id: kind,
      kind,
      sha256: { audio: 'a', video: 'b', image: 'c' }[kind].repeat(64),
      licenseStatus: 'owned',
      ...(kind !== 'image' && { durationTicks: 600000 }),
      location: {
        kind: 'archived',
        path: 'assets/test.' + { audio: 'wav', video: 'mp4', image: 'png' }[kind],
      },
    },
  };
}

const popPeak = SFX_PRESET_CATALOG.find((s) => s.id === 'pop')?.peakTick ?? 0;

it('同卡连续排片，变速按源片算时长，内联转场配对、提前原声和贴音效，允许撤除修饰', async () => {
  const f = await openWork();
  await f.command([register('image'), register('video'), register('audio')]);
  const placed = await f.edit({
    ops: [
      { op: 'place_media', assetId: 'image' },
      {
        op: 'place_media',
        assetId: 'video',
        inSec: 1,
        outSec: 7,
        speed: 2,
        zoom: { mode: 'punch_in', target: 'center' },
        fit: 'cover',
        colorGrade: 'coastal_film',
        privacyBlur: { target: { x: 0, y: 0, width: 0.3, height: 0.5 }, radius: 12 },
        transitionIn: { kind: 'slide', durationSec: 0.35, sfx: 'pop', audioLeadSec: 0.2 },
      },
      {
        op: 'place_media',
        assetId: 'image',
        durationSec: 0.5,
        zoom: false,
        transitionIn: { kind: 'slide', audioLeadSec: -0.1 },
      },
      { op: 'place_media', assetId: 'audio', atSec: 1, durationSec: 2, audioGainDb: -5 },
    ],
  });
  expect(placed.audioWarnings).toContainEqual(expect.stringContaining('标准强度'));
  expect(placed.originalAudioWarnings?.[0]?.message).toContain('变速');
  await f.review(placed.card.cardId, 'accept');
  const work = f.work();
  const main = work.tracks.find((t) => t.kind === 'main')?.clips;
  assert(main);
  const [first, video, last] = main;
  assert(first && video && last);
  expect(main.map((c) => c.range)).toEqual([
    { startTick: 0, endTick: 240000 },
    { startTick: 240000, endTick: 420000 },
    { startTick: 420000, endTick: 450000 },
  ]);
  expect(first.effects).toMatchObject([{ kind: 'zoom', scale: 1.06, exitFraction: 0 }]);
  expect(video.effects.map((e) => e.kind)).toEqual(['zoom', 'color_grade', 'privacy']);
  expect(last.effects).toEqual([]);
  expect(work.transitions).toMatchObject([
    { fromClipId: first.id, toClipId: video.id, audioOffsetTicks: -12000, durationTicks: 21000 },
    { fromClipId: video.id, toClipId: last.id, audioOffsetTicks: 6000 },
  ]);
  const audio = work.tracks.filter((t) => t.kind === 'audio').flatMap((t) => t.clips);
  expect(audio.map((c) => c.range.startTick).sort((a, b) => a - b)).toEqual([
    60000,
    240000 + 10500 - popPeak,
  ]);
  const updated = await f.edit({
    ops: [
      {
        op: 'update_clip',
        clipId: video.id,
        inSec: 2,
        outSec: 5,
        speed: 1,
        keepAudio: false,
        zoom: null,
        colorGrade: null,
        privacyBlur: null,
        transitionIn: null,
        transform: null,
      },
    ],
  });
  await f.review(updated.card.cardId, 'accept');
  const changed = f.work().tracks.find((t) => t.kind === 'main')?.clips[1];
  expect(changed?.effects).toEqual([]);
  expect(changed?.takes).toHaveLength(2);
  expect(changed?.takes[1]?.payload).toMatchObject({
    sourceRange: { startTick: 120000, endTick: 300000 },
    sourceAudio: { mode: 'off' },
  });
  expect(f.work().transitions.map((t) => t.toClipId)).toEqual([last.id]);
});

it('update_clip 按前一项修改后的实际时长双向补位，保留后续间距', async () => {
  const f = await openWork();
  await f.command(register('video'));
  const placed = await f.edit({
    ops: [0, 3, 7].map((atSec) => ({
      op: 'place_media',
      assetId: 'video',
      inSec: 1,
      outSec: 4,
      atSec,
      keepAudio: false,
    })),
  });
  await f.review(placed.card.cardId, 'accept');
  const [first, second] = placed.createdClipIds ?? [];
  assert(first && second);
  const starts = () =>
    f
      .work()
      .tracks.find((t) => t.kind === 'main')
      ?.clips.map((c) => c.range.startTick);
  const shorten = await f.edit({
    ops: [{ op: 'update_clip', clipId: first, inSec: 2, ripple: true }],
  });
  await f.review(shorten.card.cardId, 'accept');
  expect(starts()).toEqual([0, 120000, 360000]);
  const extend = await f.edit({
    ops: [
      { op: 'update_clip', clipId: first, outSec: 6, ripple: true },
      { op: 'update_clip', clipId: second, outSec: 5, ripple: true },
    ],
  });
  await f.review(extend.card.cardId, 'accept');
  expect(starts()).toEqual([0, 240000, 540000]);
  for (const ripple of [true, false])
    await expect(
      f.edit({ ops: [{ op: 'update_clip', clipId: first, inSec: 2, ripple, atSec: 0 }] }),
    ).rejects.toThrow(
      'update_clip 的 ripple 不能和 atSec 同时使用：要挪到指定位置就去掉 ripple，要让后面的片段跟上就去掉 atSec。',
    );
  await f.command({ type: 'lock_clip', clipId: first });
  for (const op of [{ op: 'update_clip', outSec: 3 }, { op: 'remove_clip' }]) {
    expect((await f.edit({ ops: [{ ...op, clipId: first, ripple: true }] })).card.status).toBe(
      'blocked_by_lock',
    );
    expect(starts()).toEqual([0, 240000, 540000]);
  }
});

it.skipIf(!testFfmpeg)('静态图分析完成后，素材清单、场记、缓推、隐私遮挡共享原图构图', async () => {
  const [detected] = await fixtureComposition('', '', [{}]);
  assert(detected);
  const spy = vi.spyOn(composition, 'analyzeImageComposition').mockResolvedValue(detected);
  onTestFinished(() => {
    spy.mockRestore();
  });
  const f = await openWork();
  const { id } = await importScreenshot(f);
  vi.spyOn(f.inspector, 'inspectImage').mockResolvedValue({ width: 1, height: 1, data: 'YQ==' });
  await vi.waitFor(() => expect(f.host.getSnapshot().assetAnalysis[id]?.status).toBe('done'), {
    timeout: 5000,
  });
  const visualNote = { summary: '正面演示' };
  const inspected = await f.media({ assetId: id, visualNote });
  expect(inspected).toMatchObject({
    composition: { faceCount: 1 },
    visualNote,
    imageSize: { width: 1, height: 1 },
    analysis: { status: 'done' },
  });
  const info = await f.call('inspect_work', {
    listSkills: true,
    templateQuery: '深空',
    sfxQuery: '溪水 实录',
    includeOutline: true,
  });
  expect(info.outline?.inventory?.assets[0]).toMatchObject({
    imageSize: { widthPx: 1, heightPx: 1 },
    visualNote,
  });
  expect(info.soundEffects?.[0]).toMatchObject({
    sfxId: 'stream',
    category: '环境',
    source: '实录',
    durationSec: 8,
    peakSec: 113249 / 60000,
  });
  expect(info.templates?.total).toBeGreaterThan(0);
  expect(info.markdown).toBeTruthy();
  const { card } = await f.edit({
    ops: [{ op: 'place_media', assetId: id, privacyBlur: { target: 'face' } }],
  });
  const effects = card.commands.flatMap((c) => (c.type === 'add_effect' ? [c.effect] : []));
  expect(effects).toMatchObject([
    { kind: 'zoom', scale: 1.06, region: { x: 0, y: 0 } },
    { kind: 'privacy', mode: 'blur', region: { x: 0, y: 0 } },
  ]);
});

it('批量调色和默认转场跳过定稿镜，撤回待审卡、审阅已接受卡的撤销', async () => {
  const f = await openWork();
  await f.command(
    ['a', 'b', 'c'].map((id, i) => add('main', clip(id, primitive, i * 60000, (i + 1) * 60000))),
  );
  await f.command({ type: 'lock_clip', clipId: 'a' });
  const before = f.manifest();
  const ops = [
    {
      op: 'set_style',
      colorGrade: 'coastal_film',
      defaultTransition: 'slide',
      variables: [{ id: 'slogan', label: '标题', value: '开场' }],
    },
  ];
  const a = await f.edit({ ops });
  const withdraw = (withdrawCardId: string) =>
    f.call('edit_timeline', { withdrawCardId, reason: '重做' });
  expect(await withdraw(a.card.cardId)).toMatchObject({
    status: 'withdrawn',
    cardId: a.card.cardId,
  });
  expect(f.manifest()).toEqual(before);
  const b = await f.edit({ ops });
  await f.review(b.card.cardId, 'accept');
  expect(f.work().transitions).toMatchObject([{ fromClipId: 'b', toClipId: 'c' }]);
  expect(
    f
      .work()
      .tracks.find((t) => t.kind === 'main')
      ?.clips.map((c) => c.effects.length),
  ).toEqual([0, 1, 1]);
  const undo = VideoToolSchemas.edit_timeline.output.options[1].parse(
    await withdraw(b.card.cardId),
  );
  expect(undo).toMatchObject({ status: 'pending', undoOfCardId: b.card.cardId });
  await f.review(undo.cardId, 'accept');
  expect(f.work().transitions).toEqual([]);
});

it('手写画面默认顺接，片头音效同卡，叠加自动避让，按秒抽帧使用待审投影', async () => {
  const f = await openWork();
  const code = "export function renderFrame(){return {html:'<b>演示</b>'}}";
  const first = await f.call('write_scene', { code });
  expect(first).toMatchObject({ trackId: 'main', startSec: 0, endSec: 4 });
  await f.review(first.card.cardId, 'accept');
  const second = await f.call('write_scene', {
    code,
    durationSec: 2,
    transitionIn: { kind: 'slide', sfx: 'pop' },
  });
  expect(second).toMatchObject({ startSec: 4, endSec: 6 });
  expect(second.card.commands).toContainEqual(expect.objectContaining({ type: 'add_transition' }));
  expect(second.card.commands).toContainEqual(
    expect.objectContaining({
      type: 'add_clip',
      trackId: 'audio',
      clip: expect.objectContaining({
        range: expect.objectContaining({ startTick: 240000 + 12000 - popPeak }),
      }),
    }),
  );
  const result = await f.call('preview_canvas', {
    cardId: second.card.cardId,
    atSec: [4.234, 123],
  });
  assert('frames' in result);
  expect(result.frames).toMatchObject([
    { frameIndex: 127, timeSec: 127 / 30 },
    { frameIndex: 179, timeSec: 179 / 30 },
  ]);
  const text = VideoToolSchemas.preview_canvas.output.options[0].parse(
    stripToolOutputImages('preview_canvas', result),
  );
  expect(text.frames).toEqual(
    result.frames.map((frame) => ({
      frameIndex: frame.frameIndex,
      timeSec: frame.timeSec,
      issues: frame.issues,
    })),
  );
  expect(text.imageNotice).toBeTruthy();
  await f.review(second.card.cardId, 'accept');
  const overlay = await f.call('write_scene', { code, track: 'overlay' });
  await f.review(overlay.card.cardId, 'accept');
  const next = await f.call('write_scene', { code, track: 'overlay' });
  expect(next.trackId).not.toBe(overlay.trackId);
  expect(next.card.commands[0]?.type).toBe('add_track');
  const revised = await f.call('write_scene', {
    code,
    clipId: overlay.clipId,
    title: '次版',
    atSec: 1,
    durationSec: 2,
  });
  expect(revised).toMatchObject({ startSec: 1, endSec: 3 });
  await f.review(revised.card.cardId, 'accept');
  const saved = f
    .work()
    .tracks.flatMap((t) => t.clips)
    .find((c) => c.id === overlay.clipId);
  expect(saved?.takes.map((t) => t.label)).toEqual(['自定义画面', '次版']);
});

it('同卡新建并合成多句旁白，真实时长覆盖估算，审阅前不动原作，音频转正后有词级时间', async () => {
  const f = await openWork();
  f.synthesizer.mockImplementation(async (text) => wave(3, text === '第一句。' ? 1.5 : 2.5));
  const before = f.manifest();
  const result = await f.call('speak_narration', {
    items: [{ text: '第一句。' }, { text: '第二句。', secondaryText: 'Second' }],
  });
  expect(result.synthesizedClipIds).toEqual(result.clipIds);
  expect(Object.values(result.durationSecByClip ?? {})).toEqual([1.5, 2.5]);
  expect(f.manifest()).toBe(before);
  await f.review(result.card.cardId, 'preview');
  const view = f.host.getSnapshot().view;
  assert(view.status === 'preview');
  expect(view.work.assets).toHaveLength(2);
  await f.review(result.card.cardId, 'accept');
  const work = f.work();
  const voices = work.tracks.filter((t) => t.kind === 'voice').flatMap((t) => t.clips);
  expect(voices.map((c) => c.range)).toEqual([
    { startTick: 0, endTick: 90000 },
    { startTick: 90000, endTick: 240000 },
  ]);
  for (const c of voices) {
    const payload = c.takes.find((t) => t.id === c.activeTakeId)?.payload;
    assert(payload?.kind === 'narration' && payload.assetId);
    expect(payload.words.length).toBeGreaterThan(0);
    const asset = work.assets.find((a) => a.id === payload.assetId);
    assert(asset);
    expect(existsSync(join(f.directory, asset.location.path))).toBe(true);
  }
  await expect(
    f.call('speak_narration', {
      items: [
        { text: '甲', pitch: 1 },
        { text: '乙', pitch: 2 },
      ],
    }),
  ).rejects.toThrow('分批');
});

it('按纠错提示调整已有底乐，接受前不落盘，定稿后仍受锁保护', async () => {
  const f = await openWork();
  await f.command(add('main', clip('main-clip', primitive, 0, 180000)));
  const fade = { ops: [{ op: 'set_audio', bgm: { fadeOutSec: 2 } }] };
  await expect(f.edit(fade)).rejects.toThrow(
    '作品里还没有底乐，请在 bgm 里指定 presetId 或 assetId',
  );
  const { card } = await f.edit({
    ops: [
      { op: 'set_audio', bgm: { presetId: 'pulse_investigation', gainDb: -8, fadeInSec: 0.25 } },
    ],
  });
  await f.review(card.cardId, 'accept');
  const music = () =>
    f
      .work()
      .tracks.flatMap((t) => t.clips)
      .filter((c) => c.id.startsWith('bgm-'));
  const [bgm] = music();
  assert(bgm);
  expect(bgm.title).toBe('悬疑推理脉冲');
  const clipId = bgm.id;
  await expect(f.edit({ ops: [{ op: 'update_clip', clipId, fadeOutSec: 2 }] })).rejects.toThrow(
    '底乐淡入淡出请用',
  );
  const result = await f.edit(fade);
  expect(result.card.status).toBe('pending');
  expect(result.card.commands).toMatchObject([{ type: 'update_effect', clipId }]);
  expect(music()).toEqual([bgm]);
  await f.review(result.card.cardId, 'accept');
  expect(music()).toMatchObject([
    {
      id: clipId,
      effects: [{ ...bgm.effects[0], gainDb: -8, fadeInTicks: 15000, fadeOutTicks: 120000 }],
    },
  ]);
  await f.command({ type: 'lock_clip', clipId });
  expect((await f.edit({ ops: [{ op: 'set_audio', bgm: { gainDb: 0 } }] })).card.status).toBe(
    'blocked_by_lock',
  );
});

it('有来源时追加底乐，跨轨按实际首尾限长淡化，全部调整增益', async () => {
  const f = await openWork();
  const op = 'set_audio';
  const presetId = 'tech_pulse';
  const { card } = await f.edit({
    ops: [
      { op, bgm: { presetId, startSec: 1, endSec: 5 } },
      { op, bgm: { presetId, startSec: 0, endSec: 2 } },
    ],
  });
  await f.review(card.cardId, 'accept');
  const adjusted = await f.edit({
    ops: [{ op, bgm: { gainDb: -3, fadeInSec: 9, fadeOutSec: 9 } }],
  });
  expect(adjusted.card.commands.map((c) => c.type)).toEqual(['add_effect', 'add_effect']);
  await f.review(adjusted.card.cardId, 'accept');
  const clips = f
    .work()
    .tracks.flatMap((t) => t.clips)
    .sort((a, b) => a.range.startTick - b.range.startTick);
  expect(clips).toMatchObject([
    { effects: [{ gainDb: -3, fadeInTicks: 120000 }] },
    { effects: [{ gainDb: -3, fadeOutTicks: 240000 }] },
  ]);
  expect(clips[0]?.effects[0]).not.toHaveProperty('fadeOutTicks');
  expect(clips[1]?.effects[0]).not.toHaveProperty('fadeInTicks');
});

it('只在整批无命令时提示空更新，并区分目标缺失和定稿锁', async () => {
  const f = await openWork();
  const update = { op: 'update_clip', clipId: 'intro' };
  await expect(f.edit({ ops: [update] })).rejects.toThrow('找不到目标片段：intro');
  await f.command(add('main', clip('intro', primitive, 0, 180000)));
  await expect(f.edit({ ops: [update] })).rejects.toThrow('update_clip 没有给出要修改的字段');
  expect((await f.edit({ ops: [update, { op: 'set_audio', ducking: true }] })).card.status).toBe(
    'pending',
  );
  await f.command({ type: 'lock_clip', clipId: 'intro' });
  await expect(f.edit({ ops: [{ op: 'set_style', colorGrade: 'coastal_film' }] })).rejects.toThrow(
    '定稿锁',
  );
});

it('清空背景音乐保留微音效，拒绝超出内核范围的闪避', async () => {
  const f = await openWork();
  await f.command(add('main', clip('main-clip', primitive, 0, 180000)));
  const sound = await f.edit({
    ops: [
      {
        op: 'set_audio',
        bgm: { presetId: 'tech_pulse', fadeInSec: 0.2, fadeOutSec: 0.4 },
        ducking: true,
        sfx: [{ sfxId: 'pop', atSec: 0.5 }],
      },
    ],
  });
  await f.review(sound.card.cardId, 'accept');
  expect(f.work().audioMix).toEqual({ duckingEnabled: true, duckingGainDb: -9 });
  const clear = await f.edit({ ops: [{ op: 'set_audio', bgm: null, ducking: false }] });
  await f.review(clear.card.cardId, 'accept');
  expect(
    f
      .work()
      .tracks.filter((t) => t.kind === 'audio')
      .flatMap((t) => t.clips),
  ).toMatchObject([{ range: { startTick: 30000 } }]);
  await expect(
    f.edit({ ops: [{ op: 'set_audio', ducking: { enabled: true, gainDb: -25 } }] }),
  ).rejects.toThrow('-24 ~ 0 dB');
});

it('仅能读授权目录内文稿或图片，按文件名入库且不自动排片', async () => {
  const f = await openWork();
  const folder = join(f.root, 'source');
  mkdirSync(folder);
  writeFileSync(join(folder, '稿件.txt'), '台词草稿');
  writeFileSync(join(folder, '示意图.png'), png);
  const { id: folderId } = addAuthorizedFolder(f.directory, folder);
  expect(await f.media({ folderId, relativePath: '稿件.txt' })).toMatchObject({
    documentText: '台词草稿',
  });
  vi.spyOn(f.inspector, 'inspectImage').mockResolvedValue({ width: 1, height: 1, data: 'YQ==' });
  const target = { folderId, relativePath: '示意图.png' };
  expect(await f.media(target)).toMatchObject({ imageSize: { width: 1, height: 1 } });
  const input = { importFrom: { source: 'local', ...target } };
  const imported = await f.call('inspect_media', input);
  expect(imported).toMatchObject({
    externalFileName: target.relativePath,
    localPath: expect.stringMatching(/source[/\\]示意图\.png$/),
    kind: 'image',
    deduplicated: false,
  });
  expect(await f.call('inspect_media', input)).toMatchObject({ deduplicated: true });
  expect(f.work().tracks.flatMap((t) => t.clips)).toEqual([]);
  await expect(
    f.call('inspect_media', {
      importFrom: { ...input.importFrom, relativePath: '../bridge.json' },
    }),
  ).rejects.toThrow();
});

it.skipIf(!testFfmpeg).each([true, false])(
  '无字幕时 includeSubtitles=%s 可通过预检并用改名后的标题导出标准 MP4',
  async (includeSubtitles) => {
    const f = await openAudioPreview();
    await f.command(add('main', clip('intro', primitive, 0, 30000)));
    const title = '山里的一天';
    const { card } = await f.edit({ ops: [{ op: 'set_style', title, titleByUser: true }] });
    await f.review(card.cardId, 'accept');
    expect(await f.outline()).toMatchObject({ title, titleSource: 'user' });
    const result = await waitForVideo((input) => f.call('export_work', input), {
      kind: 'video',
      resolution: '1080p',
      fps: 30,
      normalizeLoudness: true,
      includeSubtitles,
    });
    assert('outputPath' in result);
    expect(result).toMatchObject({ preflight: { ok: true } });
    expect(result.outputPath).toBe('exports/山里的一天.mp4');
    expect(existsSync(join(f.directory, result.outputPath))).toBe(true);
  },
);

it('标准 MP4 预检与导出仅在选中画面有可见旁白字幕时拒绝关闭字幕', async () => {
  const f = await openWork('approval_required', {
    exportWork: async (_work, _directory, _preset, options) => {
      assert(options.outputPath);
      writeFileSync(options.outputPath, 'test');
      return options.outputPath;
    },
  });
  await f.command(add('main', clip('intro', primitive, 0, 120000)));
  const check = async (cutId?: string) => {
    const input = { cutId, includeSubtitles: false };
    await expect(f.call('export_work', { kind: 'preflight', ...input })).resolves.toMatchObject({
      ok: true,
    });
    await expect(
      waitForVideo((args) => f.call('export_work', args), { kind: 'video', ...input }),
    ).resolves.toMatchObject({ status: 'completed' });
  };
  await check();
  await f.command([
    narration('line', '旁白', 60000, 120000),
    {
      type: 'set_cut',
      cut: { id: 'intro', title: '片头', segments: [{ startTick: 0, endTick: 60000 }] },
    },
    {
      type: 'set_cut',
      cut: { id: 'end', title: '片尾', segments: [{ startTick: 60000, endTick: 120000 }] },
    },
  ]);
  await check('intro');
  const edit = { ops: [{ op: 'update_clip', clipId: 'line', transform: { opacity: 0 } }] };
  const message = `这条作品有旁白字幕，标准 MP4 会按时间轴原样导出字幕。不想要字幕，请先调用 edit_timeline(${JSON.stringify(edit)}) 隐藏旁白字幕并保留声音，再导出；只导出透明包装层（layer: "overlay"）时可以直接设 includeSubtitles: false。`;
  for (const cutId of [undefined, 'end']) {
    for (const kind of ['preflight', 'video'])
      await expect(f.call('export_work', { kind, cutId, includeSubtitles: false })).rejects.toThrow(
        message,
      );
  }
  const hidden = await f.edit(edit);
  await f.review(hidden.card.cardId, 'accept');
  await check();
});

it('封面候选以作品秒数返回，显式选帧拒绝片外时间', async () => {
  const f = await openWork();
  await f.command(add('main', clip('cover', primitive, 60000, 180000)));
  const result = await f.call('export_work', { kind: 'cover' });
  assert('candidates' in result);
  expect(result.candidates.map((c) => c.atSec)).toEqual([2, 1.5, 2.5]);
  await expect(f.call('export_work', { kind: 'cover', atSec: 3, title: '片头' })).rejects.toThrow(
    '封面时刻超出作品时长',
  );
});

it('单句新建直接带声音，接受后改稿可只提交文稿', async () => {
  const f = await openWork();
  const first = await f.call('speak_narration', {
    items: [{ text: '开场', atSec: 1, durationSec: 5 }],
  });
  expect(first.synthesizedClipIds).toEqual(first.clipIds);
  await f.review(first.card.cardId, 'accept');
  const voice = f.work().tracks.find((t) => t.kind === 'voice')?.clips[0];
  assert(voice);
  expect(voice.range).toEqual({ startTick: 60000, endTick: 180000 });
  const next = await f.call('speak_narration', {
    items: [{ clipId: voice.id, text: '新稿' }],
    synthesize: false,
  });
  expect(next.synthesizedClipIds).toBeUndefined();
  expect(next.card.commands).toMatchObject([
    { type: 'add_take', take: { payload: { text: '新稿' } } },
    { type: 'switch_take' },
  ]);
  expect(f.synthesizer).toHaveBeenCalledTimes(1);
});
