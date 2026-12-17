import { expect, it } from 'vitest';
import { fixture } from '../../testing';
import { isEqualWorkView, shareSnapshot } from '../snapshot-sharing';

it('时间戳与长度不变时，片段、候选、素材、主题和解析时间轴的任一变化都要交付新投影', () => {
  const base = fixture('base');
  const { view } = base;
  if (view.status !== 'base') throw Error();
  const { work, timeline } = view;
  const track = work.tracks[0];
  const clip = track?.clips[0];
  const take = clip?.takes[0];
  const timing = timeline.clips[0];
  if (!track || !clip || !take || !timing) throw Error();
  const asset = {
    id: 'source',
    kind: 'video',
    sha256: 'a'.repeat(64),
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/old.mp4' },
  } as const;
  const original = { ...view, work: { ...work, assets: [asset] } };
  const replaceClip = (next: typeof clip) => ({
    ...original,
    work: { ...original.work, tracks: [{ ...track, clips: [next] }, ...work.tracks.slice(1)] },
  });
  const changes = [
    replaceClip({ ...clip, title: '新标题' }),
    replaceClip({ ...clip, takes: [{ ...take, label: '新候选' }, ...clip.takes.slice(1)] }),
    {
      ...original,
      work: {
        ...original.work,
        assets: [{ ...asset, location: { ...asset.location, path: 'assets/new.mp4' } }],
      },
    },
    {
      ...original,
      work: { ...original.work, visualTheme: { ...work.visualTheme, fontFamily: 'serif' } },
    },
    {
      ...original,
      timeline: { ...timeline, clips: [{ ...timing, endFrame: timing.endFrame + 1 }] },
    },
  ];
  for (const changed of changes) {
    expect(isEqualWorkView(original, changed)).toBe(false);
    expect(shareSnapshot({ ...base, view: original }, { ...base, view: changed }).view).toBe(
      changed,
    );
  }
});

it('未打开、正式、不同卡片和不同方案的投影互不复用，等价对象不依赖键顺序', () => {
  const { view } = fixture('preview');
  if (view.status !== 'preview') throw Error();
  const { cardId, ...rest } = view;
  expect(isEqualWorkView(view, { cardId, ...structuredClone(rest) })).toBe(true);
  for (const other of [
    fixture('empty').view,
    fixture('base').view,
    { ...view, workDirectory: '/synthetic/other' },
    { ...view, cardId: 'new' },
    { ...rest, planId: 'plan' },
    { ...view, baseDurationTicks: 1 },
  ])
    expect(isEqualWorkView(view, other)).toBe(false);
});
