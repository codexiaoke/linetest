import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { auditionTracks, type Send } from '../../../shared/model';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import { TimelinePanel } from '../TimelinePanel';

afterEach(() => vi.restoreAllMocks());

it.each(['base', 'preview'] as const)(
  '%s 只在人声和音频轨显示试听开关与增益控件，成片状态单独标明',
  (status) => {
    const { view } = fixture(status);
    if (view.status === 'empty') throw Error('缺少作品');
    const tracks = view.work.tracks.map((track) => {
      if (track.kind === 'voice') return { ...track, title: '旁白', muted: true, gainDb: -6 };
      if (track.kind === 'audio') return { ...track, title: '底乐', solo: true, gainDb: 3 };
      return track;
    });
    const buttons = vi.spyOn(ui, 'Button');
    const send = vi.fn<Send>(),
      toggleAudition = vi.fn();
    const audition = new Map([
      ['audio', { muted: true }],
      ['voice', { solo: true }],
    ]);
    const html = renderToStaticMarkup(
      <TimelinePanel
        view={{ ...view, work: { ...view.work, tracks } }}
        clip={undefined}
        tick={0}
        select={vi.fn()}
        seek={vi.fn()}
        send={send}
        audition={audition}
        toggleAudition={toggleAudition}
      />,
    );
    expect(html.match(/aria-label="静音轨道：/g)).toHaveLength(2);
    expect(html.match(/aria-label="独奏轨道：/g)).toHaveLength(2);
    expect(html.match(/仅试听，不影响成片/g)).toHaveLength(4);
    expect(html).toContain('成片静音');
    expect(html).toContain('成片独奏');
    expect(html).toContain('aria-label="轨道增益：旁白（-6dB）"');
    expect(html).toContain('aria-label="轨道增益：底乐（+3dB）"');
    if (status === 'base') {
      expect(html).toContain('popoverTarget=');
      expect(html).toContain('轨道增益');
    } else {
      expect(html).not.toContain('popoverTarget=');
    }
    for (const title of ['main', 'overlay', 'cue']) {
      expect(html).not.toContain('静音轨道：' + title);
      expect(html).not.toContain('独奏轨道：' + title);
    }
    for (const [label, pressed] of [
      ['静音轨道：旁白', false],
      ['独奏轨道：底乐', false],
      ['静音轨道：底乐', true],
      ['独奏轨道：旁白', true],
    ] as const) {
      const button = buttons.mock.calls.find(([p]) => p['aria-label'] === label)?.[0];
      expect(button?.['aria-pressed']).toBe(pressed);
      if (!button?.onClick || button.disabled) throw Error(label);
      Reflect.apply(button.onClick, undefined, []);
    }
    expect(toggleAudition.mock.calls).toEqual([
      ['voice', 'muted'],
      ['audio', 'solo'],
      ['audio', 'muted'],
      ['voice', 'solo'],
    ]);
    expect(send).not.toHaveBeenCalled();

    const voiceGain = buttons.mock.calls.find(
      ([p]) => p['aria-label'] === '轨道增益：旁白（-6dB）',
    )?.[0];
    expect(Boolean(voiceGain?.disabled)).toBe(status === 'preview');
    if (status === 'base' && voiceGain?.onDoubleClick) {
      Reflect.apply(voiceGain.onDoubleClick, undefined, []);
      expect(send).toHaveBeenCalledExactlyOnceWith({
        type: 'command',
        command: { type: 'set_track_audio', trackId: 'voice', gainDb: 0 },
      });
    }

    const mixed = auditionTracks(tracks, audition);
    expect(mixed.find((t) => t.id === 'audio')).toMatchObject({
      solo: true,
      muted: true,
      gainDb: 3,
    });
    expect(tracks.find((t) => t.id === 'audio')?.muted).toBeUndefined();
  },
);

it('主画面采用带原声的候选后显示原声图标和试听开关，独奏不改成片', () => {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error('缺少作品');
  const payload = {
    kind: 'media',
    stream: 'visual',
    assetId: 'v',
    sourceAudio: { mode: 'on', assetId: 'voice' },
  } as const;
  const tracks = view.work.tracks.map((track) =>
    track.kind !== 'main'
      ? track
      : {
          ...track,
          clips: track.clips.map((clip) => ({
            ...clip,
            takes: clip.takes.map((take) =>
              take.id === clip.activeTakeId ? { ...take, payload } : take,
            ),
          })),
        },
  );
  const audition = new Map([['main', { solo: true }]]);
  const html = renderToStaticMarkup(
    <TimelinePanel
      view={{ ...view, work: { ...view.work, tracks } }}
      clip={undefined}
      tick={0}
      select={vi.fn()}
      seek={vi.fn()}
      send={vi.fn()}
      audition={audition}
      toggleAudition={vi.fn()}
    />,
  );
  expect(html).toContain('aria-label="原声"');
  expect(html).toContain('静音轨道：main');
  expect(html).toContain('独奏轨道：main');
  const mixed = auditionTracks(tracks, audition);
  expect(mixed.find((t) => t.kind === 'audio')?.muted).toBe(true);
  expect(tracks.find((t) => t.kind === 'audio')?.muted).toBeUndefined();
});
