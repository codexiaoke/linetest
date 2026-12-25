import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClipSchema, type AssetRecord } from '@linetest/contracts';
import { prepareWorkScenes } from '@linetest/scene-runtime';
import { fixture } from '../../../shared/testing';
import { audioIntervals, scheduleClip } from '../audio-schedule';
import { startAudioPlaybackSession } from '../audio/audio-playback-runner';
import { PreviewMonitor } from '../PreviewMonitor';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function buildPannedClip(pan: number | [number, number]) {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error('缺少作品');
  const asset: AssetRecord = {
    id: 'sfx-tone',
    sha256: 'b'.repeat(64),
    kind: 'audio',
    location: { kind: 'archived', path: 'assets/whoosh.wav' },
    licenseStatus: 'owned',
    durationTicks: 120_000,
  };
  const clip = ClipSchema.parse({
    id: 'sfx-1',
    title: '转场风声',
    range: { startTick: 0, endTick: 120_000 },
    activeTakeId: 't1',
    takes: [
      {
        id: 't1',
        label: '转场风声',
        payload: {
          kind: 'media',
          stream: 'audio',
          assetId: asset.id,
          sourceRange: { startTick: 0, endTick: 120_000 },
        },
      },
    ],
    effects: [
      {
        id: 'g1',
        kind: 'gain',
        gainDb: -3,
        pan,
        range: { startTick: 0, endTick: 120_000 },
      },
    ],
  });
  const tracks = [{ id: 'sfx', kind: 'audio' as const, title: '音效', clips: [clip] }];
  const timeline = {
    clips: [{ clipId: clip.id, trackId: 'sfx', range: clip.range, startFrame: 0, endFrame: 60 }],
    unresolved: [],
  };
  const scene = await prepareWorkScenes({ ...view.work, assets: [asset], tracks }, timeline);
  return { scene, assets: [asset], tracks };
}

describe('P2 预览声像平移调度与手机外放监听', () => {
  it('scheduleClip 传递静态与扫频 pan，并在中途跳帧起播时精确插值当前起点声像', async () => {
    const { scene, assets, tracks } = await buildPannedClip([-1, 1]);
    const [entry] = audioIntervals(scene, assets, tracks, undefined);
    expect(entry?.timing.gains[0]?.pan).toEqual([-1, 1]);
    if (!entry) throw Error('缺少音频区间');

    const atStart = scheduleClip(entry.timing, 0, 2);
    expect(atStart?.pan).toEqual({ from: -1, to: 1, start: 0, end: 2 });

    const atMid = scheduleClip(entry.timing, 1, 2);
    expect(atMid?.pan?.from).toBeCloseTo(0, 4);
    expect(atMid?.pan?.to).toBeCloseTo(1, 4);
    expect(atMid?.pan?.start).toBeCloseTo(1, 4);
    expect(atMid?.pan?.end).toBeCloseTo(2, 4);
  });

  it('startAudioPlaybackSession 在 smallSpeaker=true 时串联单声道折叠与 280Hz–6.4kHz 带通并接入 StereoPannerNode', async () => {
    const { scene, assets, tracks } = await buildPannedClip([-0.8, 0.8]);
    const filters: Array<{ type: string; frequency: { value: number } }> = [];
    const gains: Array<{ channelCount: number; channelCountMode: string }> = [];
    const panCalls: Array<{ method: string; value: number; time: number }> = [];

    class FakeAudioContext {
      currentTime = 0;
      state = 'running';
      destination = { connect: vi.fn(), disconnect: vi.fn() };
      resume = vi.fn().mockResolvedValue(undefined);
      close = vi.fn().mockResolvedValue(undefined);
      createGain = vi.fn(() => {
        const node = {
          channelCount: 2,
          channelCountMode: 'max',
          channelInterpretation: 'speakers',
          gain: { value: 1, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
        gains.push(node);
        return node;
      });
      createBiquadFilter = vi.fn(() => {
        const node = {
          type: 'lowpass',
          frequency: { value: 0 },
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
        filters.push(node);
        return node;
      });
      createStereoPanner = vi.fn(() => ({
        pan: {
          setValueAtTime: vi.fn((value: number, time: number) =>
            panCalls.push({ method: 'set', value, time }),
          ),
          linearRampToValueAtTime: vi.fn((value: number, time: number) =>
            panCalls.push({ method: 'ramp', value, time }),
          ),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
      createBufferSource = vi.fn(() => ({
        buffer: null,
        loop: false,
        loopStart: 0,
        loopEnd: 0,
        onended: null,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      }));
    }

    vi.stubGlobal('AudioContext', FakeAudioContext);
    const cache = {
      get: () => ({ audio: () => Promise.resolve({ duration: 2 } as AudioBuffer) }),
    };
    const stop = startAudioPlaybackSession({
      cache: cache as never,
      scene,
      assets,
      tracks,
      audioMix: undefined,
      origin: { frame: 0, at: performance.now() },
      smallSpeaker: true,
      report: vi.fn(),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    stop();

    expect(gains.some((g) => g.channelCount === 1 && g.channelCountMode === 'explicit')).toBe(true);
    expect(filters).toEqual([
      expect.objectContaining({ type: 'highpass', frequency: { value: 280 } }),
      expect.objectContaining({ type: 'lowpass', frequency: { value: 6400 } }),
    ]);
    expect(panCalls[0]?.method).toBe('set');
    expect(panCalls[0]?.value).toBeCloseTo(-0.8, 1);
    expect(panCalls[1]?.method).toBe('ramp');
    expect(panCalls[1]?.value).toBeCloseTo(0.8, 1);
  });

  it('PreviewMonitor 渲染「手机外放监听」开关按钮，默认关闭态', () => {
    const { view } = fixture('base');
    if (view.status === 'empty') throw Error('缺少作品');
    const html = renderToStaticMarkup(
      <PreviewMonitor
        view={view}
        clip={undefined}
        frame={0}
        frameCount={96}
        setFrame={vi.fn()}
        send={vi.fn().mockResolvedValue(true)}
        report={vi.fn()}
        pick={vi.fn()}
        attach={vi.fn()}
        prompter={false}
        closePrompter={vi.fn()}
      />,
    );
    expect(html).toContain('aria-label="手机外放监听"');
    expect(html).toContain('aria-pressed="false"');
  });
});
