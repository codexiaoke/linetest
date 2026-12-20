import { expect, it } from 'vitest';
import { VideoToolSchemas } from '@linetest/contracts';
import { normalizeVideoToolInput } from '../tool-normalize.js';
import { parseVideoToolInput } from '../compact-tools.js';

it('底乐音量别名只在桥接层换算，原始契约仍拒绝未知字段', () => {
  const input = { ops: [{ op: 'set_audio', bgm: { volume: 0.5 } }] };
  expect(() => VideoToolSchemas.edit_timeline.input.parse(input)).toThrow('底乐音量请用 gainDb。');
  expect(parseVideoToolInput('edit_timeline', input)).toStrictEqual({
    ops: [{ op: 'set_audio', bgm: { gainDb: -6.02 } }],
  });
});

it('严格校验时间轴字段，提示路径、可用字段和修正方法', () => {
  const parse = (op: object) => parseVideoToolInput('edit_timeline', { ops: [op] });
  const update = { op: 'update_clip', clipId: 'bgm-test' };
  expect(() => parse({ ...update, fadeOutSec: 2 })).toThrow(
    /ops\[0\]：update_clip 不支持字段：fadeOutSec。可用字段：.*底乐淡入淡出请用 .*set_audio/,
  );
  expect(() => parse({ op: 'set_audio', bgm: { extra: 1 } })).toThrow(
    /ops\[0\].bgm：set_audio.bgm 不支持字段：extra。/,
  );
  expect(() => parse({ op: 'set_audio', sfx: [{ sfxId: 'pop', atSec: 0, extra: 1 }] })).toThrow(
    'ops[0].sfx[0]：set_audio.sfx[] 不支持字段：extra',
  );
  expect(() =>
    parse({ op: 'place_media', assetId: 'a', gain: 1, transition: 'cut', start: 1 }),
  ).toThrow(/片段音量请用 audioGainDb.*转场请用 transitionIn.*作品里的位置用 atSec/);
  for (const op of [
    { op: 'remove_clip', clipId: 'a' },
    { op: 'split_clip', clipId: 'a', atSec: 1 },
    { op: 'set_style' },
    { op: 'set_audio' },
  ])
    expect(() => parse({ ...op, extra: true })).toThrow(op.op + ' 不支持字段：extra');
  expect(parse({ ...update, transform: { extra: true }, audioGainDb: 0 }).ops).toEqual([
    { ...update, transform: {}, audioGainDb: 0 },
  ]);
});

it('视频原声简写仅用于放置素材，桥和宿主重复解析保持正式布尔值', () => {
  const media = { op: 'place_media', assetId: 'v' };
  const result = parseVideoToolInput('edit_timeline', {
    ops: [
      { ...media, startSec: 1, sync_voice: true, enhance_voice: true },
      { ...media, extractVoice: true, enhanceAudio: true, enhanceVoice: false },
      { ...media, detachAudio: true, syncVoice: false, denoiseVoice: true },
    ],
  });
  expect(result.ops).toEqual([
    { ...media, track: 'main', atSec: 1, syncVoice: true, enhanceVoice: true },
    { ...media, track: 'main', syncVoice: true, enhanceVoice: false },
    { ...media, track: 'main', syncVoice: false, enhanceVoice: true },
  ]);
  expect(parseVideoToolInput('edit_timeline', result)).toEqual(result);
  expect(() =>
    parseVideoToolInput('edit_timeline', {
      ops: [{ op: 'update_clip', clipId: 'c', sync_voice: true, enhanceVoice: true }],
    }),
  ).toThrow('update_clip 不支持字段：sync_voice、enhanceVoice');
  expect(() =>
    parseVideoToolInput('edit_timeline', { ...media, syncVoice: 'true', sync_voice: true }),
  ).toThrow(/syncVoice/);
});

it('素材、画面与时间轴的秒数别名在重复校验时不改变，非法值不被覆盖', () => {
  const media = { assetId: 'a', framesAtSec: [1.25] };
  expect(parseVideoToolInput('inspect_media', { assetId: 'a', frameAtSec: 1.25 })).toMatchObject(
    media,
  );
  expect(parseVideoToolInput('inspect_media', { assetId: 'a', frameAtSec: [1.25] })).toMatchObject(
    media,
  );
  expect(
    parseVideoToolInput('write_scene', { startSec: 0.2, code: 'render', durationSec: 2 }),
  ).toEqual({ atSec: 0.2, code: 'render', clickSound: true, runtime: 'html', durationSec: 2 });
  const ops = [
    { op: 'place_media', assetId: 'a', startSec: 0.5 },
    { op: 'split_clip', clipId: 'b', startSec: 1 },
    {
      op: 'set_audio',
      bgm: { assetId: 'song', startSec: 1 },
      sfx: [{ sfxId: 'paper_flip', startSec: 1.25 }],
    },
  ];
  const result = parseVideoToolInput('edit_timeline', { ops });
  expect(result).toEqual({
    ops: [
      { op: 'place_media', assetId: 'a', atSec: 0.5, track: 'main' },
      { op: 'split_clip', clipId: 'b', atSec: 1 },
      {
        op: 'set_audio',
        bgm: { assetId: 'song', startSec: 1 },
        sfx: [{ sfxId: 'paper_flip', atSec: 1.25 }],
      },
    ],
  });
  expect(parseVideoToolInput('edit_timeline', result)).toEqual(result);
  expect(ops[0]).not.toHaveProperty('atSec');
  const update = { op: 'update_clip', clipId: 'a', atSec: 0 };
  expect(parseVideoToolInput('edit_timeline', { ops: [{ ...update, startSec: 2 }] })).toEqual({
    ops: [update],
  });
  expect(
    parseVideoToolInput('edit_timeline', {
      ops: [{ op: 'place_media', assetId: 'a', sync_voice: true }],
      startSec: 1,
    }).ops,
  ).toMatchObject([{ atSec: 1, syncVoice: true }]);
  const split = { op: 'split_clip', clipId: 'a' };
  expect(parseVideoToolInput('edit_timeline', { ops: [split], startSec: 1.25 })).toEqual({
    ops: [{ ...split, atSec: 1.25 }],
  });
  expect(() =>
    parseVideoToolInput('edit_timeline', { ops: [split, split], startSec: 1.25 }),
  ).toThrow(/atSec/);
  expect(() =>
    parseVideoToolInput('write_scene', { code: 'render', atSec: -1, startSec: 1 }),
  ).toThrow(/atSec/);
  expect(() => parseVideoToolInput('inspect_media', { assetId: 'a', frameAtSec: -1 })).toThrow(
    /framesAtSec/,
  );
});

it('底乐、音效与闪避简写经过两次归一化仍只换算一次音量', () => {
  const presetId = 'pulse_investigation';
  const ops = [
    { op: 'set_audio', bgm: presetId },
    { op: 'set_audio', bgm: { bgmId: presetId, volume: 0.16 } },
    {
      op: 'set_audio',
      bgm: { preset: presetId, volume: 0.16, loop: true },
      sfx: [{ preset: 'soft_click', startSec: 1.2, volume: 0.5 }],
      ducking: { volume: 0.35 },
    },
  ];
  const normalized = normalizeVideoToolInput('edit_timeline', { ops });
  expect(normalizeVideoToolInput('edit_timeline', normalized)).toStrictEqual(normalized);
  const parsed = VideoToolSchemas.edit_timeline.input.parse(normalized);
  expect(parsed.ops).toEqual([
    { op: 'set_audio', bgm: { presetId } },
    { op: 'set_audio', bgm: { presetId, gainDb: -15.92 } },
    {
      op: 'set_audio',
      bgm: { presetId, gainDb: -15.92, loopToEnd: true },
      sfx: [{ sfxId: 'click', atSec: 1.2, gainDb: -6.02 }],
      ducking: { enabled: true, gainDb: -9.12 },
    },
  ]);
  expect(parseVideoToolInput('edit_timeline', parsed)).toStrictEqual(parsed);
  expect(ops[1]?.bgm).not.toHaveProperty('gainDb');
});

it('混音保留显式字段和清空语义，线性音量按声源限制，未知预设仍报错', () => {
  const op = 'set_audio';
  const bgm = { assetId: 'a', trackId: 'audio', loopToEnd: false, gainDb: -8 };
  const sfx = { sfxId: 'pop', atSec: 0, trackId: 'fx', gainDb: 0 };
  const ducking = { enabled: false, gainDb: -5 };
  const ops = [
    {
      op,
      bgm: { ...bgm, preset: 'bad', track: 'b', loop: true, volume: 1 },
      sfx: [{ ...sfx, preset: 'bad', startSec: 1, track: 'b', volume: 0 }],
      ducking: { ...ducking, volume: 1 },
    },
    {
      op,
      bgm: { asset: 'a', track: 'audio', volume: 0 },
      sfx: [{ id: 'ding', startSec: 2, track: 'fx', volume: 10 }],
      ducking: { volume: 0.001 },
    },
    { op, bgm: { id: 'tech_pulse', volume: 1 }, ducking: { volume: 2 } },
    { op, bgm: null },
  ];
  expect(parseVideoToolInput('edit_timeline', { ops }).ops).toEqual([
    { op, bgm, sfx: [sfx], ducking },
    {
      op,
      bgm: { assetId: 'a', trackId: 'audio', gainDb: -48 },
      sfx: [{ sfxId: 'ding', atSec: 2, trackId: 'fx', gainDb: 12 }],
      ducking: { enabled: true, gainDb: -24 },
    },
    { op, bgm: { presetId: 'tech_pulse', gainDb: 0 }, ducking: { enabled: true, gainDb: 0 } },
    { op, bgm: null },
  ]);
  expect(() => parseVideoToolInput('edit_timeline', { op, bgm: ' bad ' })).toThrow(/presetId/);
  expect(() =>
    parseVideoToolInput('edit_timeline', { op, sfx: [{ preset: 'bad', atSec: 0 }] }),
  ).toThrow(/sfxId/);
});
