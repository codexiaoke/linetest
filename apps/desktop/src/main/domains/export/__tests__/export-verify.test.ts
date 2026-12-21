import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WORK_VISUAL_THEME,
  TICKS_PER_SECOND,
  VideoToolSchemas,
  type WorkDocument,
} from '@linetest/contracts';
import { resolveTimeline } from '@linetest/core';
import {
  analyzeReviewDiagnostics,
  planStoryboardSamples,
} from '../../../agent/session/agent-preview.js';
import { clip } from './export-test-helpers.js';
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
    const res = parseFfmpegVerifyOutput(
      stderr,
      15_000_000,
      {
        expectedWidthPx: 1920,
        expectedHeightPx: 1080,
        expectedFps: 30,
        expectAudio: true,
        targetLufs: -16,
      },
      'video,55.100000\naudio,55.100000',
    );
    expect(res.ok).toBe(true);
    expect(res.widthPx).toBe(1920);
    expect(res.heightPx).toBe(1080);
    expect(res.fps).toBe(30);
    expect(res.durationSec).toBe(55.1);
    expect(res.audioDurationSec).toBe(55.1);
    expect(res.durationDriftMs).toBe(0);
    expect(res.lufs).toBe(-16.1);
    expect(res.truePeakDb).toBe(-1.5);
    expect(res.blackSegments).toBe(0);
    expect(res.warnings).toEqual([]);
  });

  const log = `Duration: 00:00:04.00
  Stream #0:0: Video: h264, yuv420p, 1280x720, 30 fps
  Stream #0:1: Audio: aac, 48000 Hz, stereo
frame=90 time=00:00:04.00`;

  it('只比较流时长，差值恰好 100 ms 不告警，音轨超长时不误报缺声', () => {
    const check = (audio: string) =>
      parseFfmpegVerifyOutput(log, 1000, {}, `video,3.000000\naudio,${audio}`);
    expect(check('2.900000')).toMatchObject({ ok: true, durationDriftMs: 100 });
    const longer = check('3.101000');
    expect(longer).toMatchObject({
      ok: false,
      durationSec: 3,
      audioDurationSec: 3.101,
      durationDriftMs: 101,
    });
    expect(longer.warnings[0]).toContain('音轨比画面多出一段');
  });

  it('没有流时长时不拿容器和整体进度补数，也不判为一致', () => {
    const missing = parseFfmpegVerifyOutput(log, 1000);
    expect(missing.ok).toBe(false);
    expect(missing.durationSec).toBeUndefined();
    expect(missing.audioDurationSec).toBeUndefined();
    expect(missing.durationDriftMs).toBeUndefined();
    const partial = parseFfmpegVerifyOutput(log, 1000, {}, 'video,3.000000\naudio,N/A');
    expect(partial.ok).toBe(false);
    expect(partial.durationSec).toBe(3);
    expect(partial.durationDriftMs).toBeUndefined();
  });

  it('纯视频只报画面时长', () => {
    const result = parseFfmpegVerifyOutput(
      'Stream #0:0: Video: h264, 1280x720, 30 fps',
      1000,
      { expectAudio: false },
      'video,3.000000',
    );
    expect(result).toMatchObject({ ok: true, durationSec: 3 });
    expect(result.audioDurationSec).toBeUndefined();
    expect(result.durationDriftMs).toBeUndefined();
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
    const res = parseFfmpegVerifyOutput(
      stderr,
      1_000_000,
      {
        expectedWidthPx: 1920,
        expectedHeightPx: 1080,
        expectedFps: 30,
        expectAudio: true,
        targetLufs: -16,
      },
      'video,10.000000\naudio,10.000000',
    );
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
  const scene = { kind: 'primitive_scene', objects: [], actions: [] };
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
          clip('c1', scene, 0, dur, { title: '第一幕' }),
          clip('c2', scene, dur, dur * 2, { title: '第二幕' }),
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
    const planned = planStoryboardSamples(
      work,
      timeline,
      VideoToolSchemas.preview_canvas.input.parse({ sampleCount: 8, strategy: 'review' }),
    );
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
