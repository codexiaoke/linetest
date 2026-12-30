import { expect, it } from 'vitest';
import { captureFixture, fixture } from '../../../shared/testing';
import {
  DIRECTOR_STYLE_PRESETS,
  displayDirectorPrompt,
  getAssetSuggestions,
  getDirectorSuggestions,
  PACKAGE_CAPTURE_PROMPT,
} from '../composer/director-presets';

it('只提供六套成片风格，缺少对应预设的字段不发送', () => {
  expect(DIRECTOR_STYLE_PRESETS).toStrictEqual([
    {
      label: '清新旅行 Vlog',
      bgmPreset: 'coastal_breeze',
      direction: '通透调色、轻快踩点、片名和地点邮戳',
    },
    {
      label: '电影感短片',
      subtitleStyle: 'cinema',
      direction: '电影调色、宽银幕黑边、章节卡、节奏舒缓',
    },
    {
      label: '口播干货',
      subtitleStyle: 'kinetic_bold',
      direction: '去掉气口和口误，用口播粗字突出关键词，要点逐条亮出',
    },
    {
      label: '纸稿知识讲解',
      visualThemePreset: 'draft_paper',
      subtitleStyle: 'cinema',
      bgmPreset: 'minimal_focus',
      direction: '用影院字幕突出关键词',
    },
    {
      label: '深空科技科普',
      visualThemePreset: 'cyber_dark',
      subtitleStyle: 'cinema',
      bgmPreset: 'cosmic_pad',
      direction: '用影院字幕突出关键词',
    },
    {
      label: '9:16 竖屏短视频',
      aspectRatio: '9:16',
      subtitleStyle: 'kinetic_bold',
      direction: '按竖屏安全区构图，前三秒用强钩子切入，用口播粗字突出关键词',
    },
  ]);
});

it('口播和竖屏预设升级后仍能识别旧会话的影院与逐词字幕前缀', () => {
  const old = [
    {
      label: '口播干货',
      subtitleStyle: 'kinetic_bold',
      direction: '去掉气口和口误，用口播粗字逐词高亮，要点逐条亮出',
    },
    {
      label: '9:16 竖屏短视频',
      aspectRatio: '9:16',
      subtitleStyle: 'kinetic_bold',
      direction: '按竖屏安全区构图，前三秒用强钩子切入，用口播粗字逐词高亮',
    },
    {
      label: '口播干货',
      subtitleStyle: 'cinema',
      direction: '去掉气口和口误，关键词弹出，要点逐条亮出',
    },
    {
      label: '9:16 竖屏短视频',
      aspectRatio: '9:16',
      subtitleStyle: 'cinema',
      direction: '按竖屏安全区构图，前三秒用强钩子切入，用影院字幕突出关键词',
    },
  ];
  for (const style of old) {
    expect(displayDirectorPrompt(`[成片风格] ${JSON.stringify(style)}\n\n旧请求`)).toBe(
      `风格：${style.label}\n\n旧请求`,
    );
  }
});

it('旧对话里的插话标记不展示，正文中间的同样文字保留', () => {
  expect(displayDirectorPrompt('[插话] 搜索')).toBe('搜索');
  expect(displayDirectorPrompt('解释 [插话] 是什么')).toBe('解释 [插话] 是什么');
});

const { asset: capture } = captureFixture();
const video = {
  ...capture,
  id: 'video',
  location: { kind: 'external' as const, path: '/tmp/assets/captures/movie.mp4' },
};
const short = { ...video, id: 'short' };
const audio = { ...video, id: 'audio', kind: 'audio' as const };
const transcript = {
  status: 'done',
  progress: 1,
  shotCount: 1,
  transcriptStatus: 'done',
  segmentCount: 3,
} as const;
const assets = [video, short, capture, audio];
const refs = (...ids: string[]) => ids.map((assetId) => ({ kind: 'asset', assetId }));

it('三句起建议精剪，少于三句的视频过半时建议 Vlog，只有归档录屏可包装', () => {
  const analysis = {
    video: transcript,
    short: { ...transcript, segmentCount: 2 },
    audio: transcript,
  };
  const suggestions = getAssetSuggestions(assets, analysis);
  expect(suggestions).toEqual([
    { prompt: '把这段口播剪干净，去掉气口和口误。', references: refs(video.id) },
    {
      prompt: '把这些素材剪成一条 30 秒左右的 Vlog，配上合适的音乐。',
      references: refs(video.id, short.id, capture.id),
    },
    { prompt: PACKAGE_CAPTURE_PROMPT, references: refs(capture.id) },
  ]);
  expect(getAssetSuggestions([video, short], analysis)).toEqual([suggestions[0]]);
  expect(getAssetSuggestions([video, short], {})[0]?.references).toEqual(refs(video.id, short.id));
});

it.each([
  { ...transcript, status: 'queued' as const },
  { ...transcript, status: 'running' as const, stage: 'shots' as const },
  { ...transcript, transcriptStatus: 'transcribing' as const },
])('有素材排队、分析或补转写时暂不推荐 $status $transcriptStatus', (state) => {
  expect(getAssetSuggestions(assets, { video: transcript, audio: state })).toEqual([]);
});

it('单个未转写视频回退到查看视听素材，各建议按原顺序最多引用十二项', () => {
  const many = Array.from({ length: 13 }, (_, i) => ({ ...audio, id: String(i) }));
  expect(getAssetSuggestions([{ ...video, id: 'font', kind: 'font' }, video, ...many], {})).toEqual(
    [
      {
        prompt: '先看看这些素材，告诉我能剪成什么样的片子。',
        references: refs(video.id, ...many.slice(0, 11).map((a) => a.id)),
      },
    ],
  );
  const videos = many.map((a) => ({ ...a, kind: 'video' as const }));
  expect(getAssetSuggestions(videos, {})[0]?.references).toEqual(
    refs(...videos.slice(0, 12).map((a) => a.id)),
  );
});

it('主画满三段且无转场时建议转场，最多三条，整体检查始终在末尾', () => {
  const { view } = fixture('base');
  if (view.status !== 'base') throw Error();
  const { work } = view;
  const clip = work.tracks[0]?.clips[0];
  if (!clip) throw Error();
  const tracks = work.tracks.map((t) =>
    t.kind === 'main' ? { ...t, clips: [clip, { ...clip, id: 'b' }, { ...clip, id: 'c' }] } : t,
  );
  const music = '配一段合适的底乐，人声出来时自动压低。';
  const portrait = '再出一个 9:16 竖屏版本。';
  const check = '从头到尾检查一遍画面和声音，有问题直接改。';
  expect(getDirectorSuggestions(work).map((s) => s.prompt)).toEqual([music, portrait, check]);
  expect(getDirectorSuggestions({ ...work, tracks }).map((s) => s.prompt)).toEqual([
    music,
    '给段落之间加上自然的转场。',
    check,
  ]);
  expect(
    getDirectorSuggestions({
      ...work,
      tracks,
      transitions: [
        { id: 'tr', kind: 'fade', fromClipId: clip.id, toClipId: 'b', durationTicks: 1000 },
      ],
    }).map((s) => s.prompt),
  ).toEqual([music, portrait, check]);
  const voiceOnly = work.tracks.map((t) => ({
    ...t,
    clips: t.kind === 'voice' ? [{ ...clip, activeTakeId: 'take-b' }] : [],
  }));
  expect(getDirectorSuggestions({ ...work, tracks: voiceOnly }).map((s) => s.label)).toEqual([
    '配音对齐画面',
    '出竖屏版',
    '整体检查',
  ]);
});
