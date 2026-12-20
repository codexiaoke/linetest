import { expect, it } from 'vitest';
import {
  ClipSchema,
  TICKS_PER_SECOND,
  type AssetRecord,
  type Clip,
  type ClipPayload,
  type MediaPayload,
  type TickRange,
  type Track,
} from '@linetest/contracts';
import { transcriptUsage } from '../model/transcript-usage';

function ms(startMs: number, endMs: number) {
  return {
    startTick: startMs * (TICKS_PER_SECOND / 1000),
    endTick: endMs * (TICKS_PER_SECOND / 1000),
  };
}

const voice: AssetRecord = {
  id: 'voice-ext-123',
  sha256: 'a'.repeat(64),
  kind: 'audio',
  location: { kind: 'archived', path: 'assets/voice-extract-123.wav' },
  licenseStatus: 'owned',
};
const lines = [ms(0, 1000), ms(1000, 2000)];
function video(sourceRange: TickRange): MediaPayload {
  return {
    kind: 'media',
    stream: 'visual',
    assetId: 'talk',
    sourceRange,
    sourceAudio: { mode: 'on', assetId: voice.id },
  };
}

function clip(payload: ClipPayload, range = ms(9000, 10000), id = 'clip') {
  return ClipSchema.parse({
    id,
    title: id,
    range,
    activeTakeId: 'a',
    takes: [{ id: 'a', label: '初剪', payload }],
  });
}

function track(kind: Track['kind'], ...clips: Clip[]): Track {
  return { kind, id: kind, title: kind, clips };
}

function usage(tracks: Track[], segments = lines, id = 'talk') {
  return transcriptUsage({ tracks, assets: [voice] }, id, segments);
}

it('空时间轴和素材仅在未启用候选中都视作未上轨', () => {
  expect(usage([])).toMatchObject({ status: 'absent', states: ['unused', 'unused'], used: 0 });
  const other = clip({ ...video(ms(0, 1000)), assetId: 'other' });
  other.takes.push({ id: 'b', label: '备选', payload: video(ms(0, 1000)) });
  expect(usage([track('main', other)]).status).toBe('absent');
});

it('按报告的 28 句和 10 段合成取段，跳过第 3 句，第 17 句中间有洞，末段跨句', () => {
  const segments = [
    [588, 4588],
    [5484, 8164],
    [8664, 10284],
    [11948, 18048],
    [19148, 24348],
    [24428, 33068],
    [33188, 43188],
    [44172, 47652],
    [47652, 53772],
    [53772, 62152],
    [63404, 72204],
    [73752, 74412],
    [76000, 89720],
    [90500, 100500],
    [101356, 106916],
    [107656, 116836],
    [117496, 127716],
    [128384, 136524],
    [136524, 146384],
    [146424, 147104],
    [148620, 151900],
    [152280, 158060],
    [158520, 161560],
    [162988, 163688],
    [163688, 168648],
    [169488, 176408],
    [176768, 179348],
    [181352, 188532],
  ] as const;
  const cuts = [
    [1785, 4852],
    [90330, 98830],
    [56950, 62283],
    [63180, 72480],
    [117330, 123930],
    [125230, 130930],
    [131470, 147303],
    [147770, 160503],
    [164841, 179508],
    [180890, 188990],
  ] as const;
  let cursor = 0;
  const clips = cuts.map(([start, end], index) => {
    const placed = clip(video(ms(start, end)), ms(cursor, cursor + end - start), String(index));
    cursor += end - start;
    return placed;
  });
  const result = usage(
    [track('main', ...clips)],
    segments.map(([start, end]) => ms(start, end)),
  );
  expect(result).toMatchObject({
    status: 'audible',
    total: 28,
    used: 15,
    full: 8,
    partial: 7,
    unused: 13,
  });
  expect(result.states[2]).toBe('unused');
  expect(result.states[16]).toBe('partial');
  expect(result.states.slice(23)).toEqual(['unused', 'partial', 'full', 'full', 'full']);
});

it('只计启用版本，初剪擦边 38 毫秒，复剪下一句从完整变为部分', () => {
  const item = clip(video(ms(163650, 168648)));
  item.takes.push({ id: 'b', label: '复剪', payload: video(ms(164841, 169839)) });
  const pair = [ms(162988, 163688), ms(163688, 168648)];
  expect(usage([track('main', item)], pair).states).toEqual(['unused', 'full']);
  expect(usage([track('main', { ...item, activeTakeId: 'b' })], pair).states).toEqual([
    'unused',
    'partial',
  ]);
});

it('重放和重叠只计一次，相接取段合并，句尾与下一句相邻零交集', () => {
  const first = clip(video(ms(0, 500)));
  const duplicate = clip(video(ms(0, 500)), ms(3000, 3500), 'dup');
  const overlap = clip(video(ms(400, 800)), ms(3500, 3900), 'overlap');
  const adjacent = clip(video(ms(800, 1000)), ms(3900, 4100), 'tail');
  expect(usage([track('main', first, duplicate, overlap)]).states).toEqual(['partial', 'unused']);
  expect(usage([track('main', first, duplicate, overlap, adjacent)]).states).toEqual([
    'full',
    'unused',
  ]);
});

it.each([
  [149, 'unused'],
  [150, 'partial'],
  [849, 'partial'],
  [850, 'full'],
] as const)('覆盖 %i 毫秒按 150 毫秒边界分类', (duration, state) => {
  expect(usage([track('main', clip(video(ms(0, duration))))]).states).toEqual([state, 'unused']);
});

it('没有原声绑定、显式关闭、轨道静音或其他音轨独奏都只使用画面', () => {
  const visual = video(ms(0, 1000));
  const main = track('main', clip(visual));
  for (const tracks of [
    [track('main', clip({ ...visual, sourceAudio: undefined }))],
    [track('main', clip({ ...visual, sourceAudio: { mode: 'off' } }))],
    [{ ...main, muted: true }],
    [main, { ...track('voice'), solo: true }],
  ])
    expect(usage(tracks)).toMatchObject({ status: 'visual', used: 0 });
});

it('分离旁白按来源和自身取段统计，移动或移走画面仍可识别，同一 WAV 的其他来源不计', () => {
  const narration: ClipPayload = {
    kind: 'narration',
    assetId: voice.id,
    sourceVideoId: 'talk',
    sourceRange: ms(1000, 2000),
    text: '第二句',
    words: [],
  };
  const audio = track(
    'voice',
    clip(narration),
    clip({ ...narration, sourceVideoId: 'other', sourceRange: ms(0, 1000) }, ms(0, 1000), 'other'),
  );
  const main = track(
    'main',
    clip({ ...video(ms(0, 1000)), sourceAudio: { mode: 'off' } }, ms(3000, 4000)),
  );
  expect(usage([audio]).states).toEqual(['unused', 'full']);
  expect(usage([main, audio]).states).toEqual(['unused', 'full']);
  expect(usage([main, { ...audio, muted: true }]).status).toBe('visual');
});

it('旧作品只识别唯一配对的归档原声，不把同时出现的配音当作原声', () => {
  const sourceRange = ms(0, 1000);
  const muted: MediaPayload = { ...video(sourceRange), sourceAudio: { mode: 'off' } };
  const main = track('main', clip(muted));
  const narration: ClipPayload = {
    kind: 'narration',
    assetId: voice.id,
    sourceRange,
    text: '第一句',
    words: [],
  };
  const audio = track('voice', clip(narration));
  expect(usage([main, audio]).states).toEqual(['full', 'unused']);
  expect(usage([main, track('voice', clip({ ...narration, assetId: 'tts' }))]).status).toBe(
    'visual',
  );
  expect(usage([main, track('overlay', clip({ ...muted, assetId: 'other' })), audio]).status).toBe(
    'visual',
  );
});

it('变速画面按混音规则停播原声，独立音频按原片区间计时，不受作品位置和时长影响', () => {
  const playback = { mode: 'play', speed: 2, reverse: false, loop: false } as const;
  const sourceRange = ms(1000, 2000);
  const main = track('main', clip({ ...video(sourceRange), playback }, ms(0, 500)));
  const audio = track(
    'audio',
    clip({ kind: 'media', stream: 'audio', assetId: 'talk', sourceRange, playback }, ms(0, 500)),
  );
  expect(usage([main]).status).toBe('visual');
  expect(usage([audio]).states).toEqual(['unused', 'full']);
});

it('无显式源窗口时从原片零点按片段时长计，不沿用作品位置', () => {
  const audio = clip({ kind: 'media', stream: 'audio', assetId: 'talk' });
  expect(usage([track('audio', audio)]).states).toEqual(['full', 'unused']);
});
