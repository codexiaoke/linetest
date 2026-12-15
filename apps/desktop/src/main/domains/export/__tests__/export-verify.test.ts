import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WORK_VISUAL_THEME,
  TICKS_PER_SECOND,
  type WorkDocument,
} from '@linetest/contracts';
import { resolveTimeline } from '@linetest/core';
import {
  analyzeReviewDiagnostics,
  planStoryboardSamples,
} from '../../../agent/session/agent-preview.js';
import { parseFfmpegVerifyOutput } from '../export-verify.js';

describe('export-verify: parseFfmpegVerifyOutput', () => {
  it('正常解析 1080p/30fps/-16 LUFS 无黑场成片', () => {
    const stderr = `
Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'out.mp4':
  Duration: 00:00:55.10, start: 0.000000, bitrate: 2270 kb/s
  Stream #0:0[0x1](und): Video: h264 (High), yuv420p(tv, bt709), 1920x1080, 2100 kb/s, 30 fps, 30 tbr
  Stream #0:1[0x2](und): Audio: aac (LC), 48000 Hz, stereo, fltp, 160 kb/s
frame= 1653 fps=412 q=-0.0 Lsize=N/A time=00:00:55.10 bitrate=N/A speed=13.7x
[Parsed_ebur128_0 @ 0x1] Summary:
  Integrated loudness:
    I:         -16.1 LUFS
    Threshold: -26.4 LUFS
  True peak:
    Peak:       -1.5 dBFS
`;
    const res = parseFfmpegVerifyOutput(stderr, 15_000_000, {
      expectedWidthPx: 1920,
      expectedHeightPx: 1080,
      expectedFps: 30,
      expectAudio: true,
      targetLufs: -16,
    });
    expect(res.ok).toBe(true);
    expect(res.widthPx).toBe(1920);
    expect(res.heightPx).toBe(1080);
    expect(res.fps).toBe(30);
    expect(res.durationSec).toBe(55.1);
    expect(res.lufs).toBe(-16.1);
    expect(res.truePeakDb).toBe(-1.5);
    expect(res.blackSegments).toBe(0);
    expect(res.warnings).toEqual([]);
  });

  it('检出分辨率偏差、响度偏离与黑场告警', () => {
    const stderr = `
  Duration: 00:00:10.00, start: 0.000000
  Stream #0:0: Video: h264, yuv420p, 1280x720, 24 fps
  Stream #0:1: Audio: aac, 48000 Hz, stereo
[blackdetect @ 0x1] black_start:2.0 black_end:2.8 black_duration:0.8
frame=240 time=00:00:10.00
Summary:
    I:         -24.2 LUFS
    Peak:       -0.1 dBFS
`;
    const res = parseFfmpegVerifyOutput(stderr, 1_000_000, {
      expectedWidthPx: 1920,
      expectedHeightPx: 1080,
      expectedFps: 30,
      expectAudio: true,
      targetLufs: -16,
    });
    expect(res.ok).toBe(false);
    expect(res.blackSegments).toBe(1);
    expect(res.warnings.some((w) => w.includes('1280×720'))).toBe(true);
    expect(res.warnings.some((w) => w.includes('24 fps'))).toBe(true);
    expect(res.warnings.some((w) => w.includes('-24.2 LUFS'))).toBe(true);
    expect(res.warnings.some((w) => w.includes('削波'))).toBe(true);
    expect(res.warnings.some((w) => w.includes('黑场'))).toBe(true);
  });
});

function makeTwoSceneWork(withTransition: boolean): WorkDocument {
  const dur = 5 * TICKS_PER_SECOND;
  return {
    schemaVersion: 1,
    metadata: {
      id: 'w1',
      title: '测试',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    },
    aspectRatio: '16:9',
    fps: { numerator: 30, denominator: 1 },
    visualTheme: DEFAULT_WORK_VISUAL_THEME,
    assets: [],
    tracks: [
      {
        id: 'main',
        kind: 'main',
        title: '主画面',
        muted: false,
        solo: false,
        clips: [
          {
            id: 'c1',
            title: '第一幕',
            range: { startTick: 0, endTick: dur },
            activeTakeId: 't1',
            takes: [
              {
                id: 't1',
                label: 'v1',
                payload: { kind: 'primitive_scene', objects: [], actions: [] },
              },
            ],
            transform: {
              x: 0,
              y: 0,
              width: 1,
              height: 1,
              rotationDegrees: 0,
              opacity: 1,
              blendMode: 'normal',
              fit: 'contain',
            },
            effects: [],
            cues: [],
            aspectOverrides: {},
            provenance: [],
            locks: { locked: false, elementIds: [] },
          },
          {
            id: 'c2',
            title: '第二幕',
            range: { startTick: dur, endTick: dur * 2 },
            activeTakeId: 't2',
            takes: [
              {
                id: 't2',
                label: 'v1',
                payload: { kind: 'primitive_scene', objects: [], actions: [] },
              },
            ],
            transform: {
              x: 0,
              y: 0,
              width: 1,
              height: 1,
              rotationDegrees: 0,
              opacity: 1,
              blendMode: 'normal',
              fit: 'contain',
            },
            effects: [],
            cues: [],
            aspectOverrides: {},
            provenance: [],
            locks: { locked: false, elementIds: [] },
          },
        ],
      },
    ],
    transitions: withTransition
      ? [
          {
            id: 'tr1',
            fromClipId: 'c1',
            toClipId: 'c2',
            kind: 'zoom_through',
            easing: 'spring',
            durationTicks: Math.round(0.4 * TICKS_PER_SECOND),
          },
        ]
      : [],
    annotations: [],
    pronunciationDict: [],
    variables: [],
    cuts: [],
  };
}

describe('agent-preview: strategy=review 审片抽样与诊断', () => {
  it('覆盖每幕 78% 动作落点与切点中/后帧，并检出 0 转场与重复静止风险', () => {
    const work = makeTwoSceneWork(false);
    const timeline = resolveTimeline(work);
    const planned = planStoryboardSamples(work, timeline, {
      sampleCount: 8,
      strategy: 'review',
      saveOnly: false,
    });
    expect(planned.samples.some((s) => s.sampleRole === 'settled')).toBe(true);
    expect(planned.samples.some((s) => s.sampleRole === 'seam_before')).toBe(true);

    const diag = analyzeReviewDiagnostics(
      work,
      timeline,
      planned.samples,
      planned.samples.map((s) => ({
        frameIndex: s.frameIndex,
        image: { mimeType: 'image/png', data: 'SAME_FRAME_DATA' },
        issues:
          s.sampleRole === 'settled' && s.clipId === 'c1'
            ? [{ kind: 'small_text', clipId: 'c1', message: '手机端字号过小' }]
            : [],
      })),
    );
    expect(diag.transitionOverlapSec).toBe(0);
    expect(diag.seamWarnings.some((w) => w.includes('0 处动态转场'))).toBe(true);
    expect(diag.staticWarnings.some((w) => w.includes('幻灯片重复风险'))).toBe(true);
    expect(diag.mobileLegibilityWarnings.some((w) => w.includes('手机端字号过小'))).toBe(true);

    const withTrans = makeTwoSceneWork(true);
    const diag2 = analyzeReviewDiagnostics(
      withTrans,
      resolveTimeline(withTrans),
      planned.samples,
      [],
    );
    expect(diag2.transitionOverlapSec).toBe(0.4);
    expect(diag2.seamWarnings).toEqual([]);
  });
});
