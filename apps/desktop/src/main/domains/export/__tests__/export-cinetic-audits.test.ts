import { describe, expect, it } from 'vitest';
import { analyzePcmAudioQuality, parseProbedStreamsJson } from '../export-audio-audit.js';
import { parseFfmpegVerifyOutput } from '../export-verify.js';
import {
  analyzeMotionPacing,
  detectLocalFlash,
  type PacingSample,
} from '../rasterizer/motion-pacing.js';
import { buildFfmpegEncodeArgs } from '../video/ffmpeg-encode.js';

describe('P0 成片色彩标记与音频相位/片尾体检', () => {
  it('标准 MP4 编码参数自动注入 Rec.709 矩阵转换与双层色彩标记，透明包装层不重复覆盖 -vf', () => {
    const preset = {
      aspectRatio: '16:9' as const,
      widthPx: 1920,
      heightPx: 1080,
      fps: { numerator: 30, denominator: 1 },
      format: 'mp4' as const,
    };
    const mp4Args = buildFfmpegEncodeArgs({
      preset,
      totalFrames: 30,
      pipeFormat: 'raw-bgra',
      audio: [],
      videoEncoderArgs: ['-c:v', 'h264_videotoolbox', '-q:v', '65'],
      tempPath: '/tmp/test.mp4',
    });
    expect(mp4Args).toContain('-vf');
    expect(mp4Args.some((arg) => arg.includes('out_color_matrix=bt709'))).toBe(true);
    expect(mp4Args).toContain('-color_primaries');
    expect(mp4Args).toContain('bt709');
    expect(mp4Args).toContain('-color_range');
    expect(mp4Args).toContain('tv');

    const overlayArgs = buildFfmpegEncodeArgs({
      preset,
      totalFrames: 30,
      pipeFormat: 'png',
      audio: [],
      videoEncoderArgs: ['-c:v', 'prores_ks', '-vf', 'scale=out_color_matrix=bt709'],
      tempPath: '/tmp/overlay.mov',
      pixelFormat: 'yuva444p10le',
    });
    expect(overlayArgs.filter((arg) => arg === '-vf')).toHaveLength(1);
  });

  it('ffprobe 流 JSON 解析区分合格与缺失 Rec.709 标记的 H.264', () => {
    const ok = parseProbedStreamsJson(
      JSON.stringify({
        streams: [
          {
            codec_type: 'video',
            codec_name: 'h264',
            duration: '5.000000',
            color_range: 'tv',
            color_space: 'bt709',
            color_transfer: 'bt709',
            color_primaries: 'bt709',
          },
          { codec_type: 'audio', codec_name: 'aac', duration: '5.000000' },
        ],
      }),
    );
    expect(ok).toEqual({ streamsCsv: 'video,5.000000\naudio,5.000000', colorTagsOk: true });

    const bad = parseProbedStreamsJson(
      JSON.stringify({
        streams: [
          {
            codec_type: 'video',
            codec_name: 'h264',
            duration: '5.000000',
            color_range: 'pc',
            color_space: 'unknown',
          },
        ],
      }),
    );
    expect(bad.colorTagsOk).toBe(false);
    expect(bad.colorDetail).toContain('range=pc');
  });

  it('检测反相立体声单声道折叠衰减与片尾硬切截断，并接入 parseFfmpegVerifyOutput 告警', () => {
    const rate = 48_000;
    const frames = rate; // 1 秒立体声
    const antiPhase = new Float32Array(frames * 2);
    for (let i = 0; i < frames; i++) {
      const sample = 0.5 * Math.sin((2 * Math.PI * 440 * i) / rate);
      antiPhase[i * 2] = sample;
      antiPhase[i * 2 + 1] = -sample;
    }
    const audit = analyzePcmAudioQuality(antiPhase, 2, rate);
    expect(audit.monoFoldDropDb).toBeGreaterThan(20);
    expect(audit.tailAbrupt).toBe(true);
    expect(audit.tailPeakDb).toBeGreaterThan(-10);

    // 同相且末尾自然淡出的音频不告警
    const clean = new Float32Array(frames * 2);
    for (let i = 0; i < frames; i++) {
      const fade = i > frames - 4800 ? (frames - i) / 4800 : 1;
      const sample = 0.4 * fade * Math.sin((2 * Math.PI * 440 * i) / rate);
      clean[i * 2] = sample;
      clean[i * 2 + 1] = sample;
    }
    const cleanAudit = analyzePcmAudioQuality(clean, 2, rate);
    expect(cleanAudit.monoFoldDropDb).toBeLessThan(0.1);
    expect(cleanAudit.tailAbrupt).toBe(false);

    const log = `Stream #0:0: Video: h264, yuv420p, 1920x1080, 30 fps
Stream #0:1: Audio: aac, 48000 Hz, stereo
Summary:
  I: -16.0 LUFS
  Peak: -2.0 dBFS`;
    const verified = parseFfmpegVerifyOutput(
      log,
      2_000_000,
      { checkTailDecay: true },
      {
        streamsCsv: 'video,1.000000\naudio,1.000000',
        colorTagsOk: false,
        colorDetail: 'range=unspecified',
        audioAudit: audit,
      },
    );
    expect(verified.ok).toBe(false);
    expect(verified.colorTagsOk).toBe(false);
    expect(verified.monoFoldDropDb).toBeGreaterThan(20);
    expect(verified.warnings.some((w) => w.includes('Rec.709'))).toBe(true);
    expect(verified.warnings.some((w) => w.includes('相位抵消'))).toBe(true);
    expect(verified.warnings.some((w) => w.includes('硬切截断'))).toBe(true);
  });
});

describe('P0 逐帧体检增强：局部单帧闪断与节奏冷场分析', () => {
  it('捕获 192×108 画面中面积不足 2% 的 4×4 局部单帧闪烁，静止与持续变化不误报', () => {
    const w = 192;
    const h = 108;
    const before = new Uint8Array(w * h).fill(20);
    const mid = before.slice();
    const after = before.slice();
    // 仅点亮左上角 10×10 像素（约 0.48% 画面，远低于全屏 10% 突变门槛）
    for (let y = 20; y < 30; y++) {
      for (let x = 30; x < 40; x++) {
        mid[y * w + x] = 220;
      }
    }
    const hit = detectLocalFlash(before, mid, after, { width: w, height: h });
    expect(hit).toBeDefined();
    expect(hit?.[0]).toBeGreaterThan(0.1);
    expect(hit?.[0]).toBeLessThan(0.3);
    expect(hit?.[1]).toBeGreaterThan(0.15);
    expect(hit?.[1]).toBeLessThan(0.35);

    // 持续出现（after 保持亮起）不算单帧闪断
    expect(detectLocalFlash(before, mid, mid, { width: w, height: h })).toBeUndefined();
  });

  it('按 200 ms 帧差识别持续 1.2 秒以上的冷场区间，并区分最弱与最强窗口', () => {
    const w = 64;
    const h = 36;
    const samples: PacingSample[] = [];
    // 0.0s–2.0s 持续运动，2.0s–4.0s 完全静止，4.0s–5.0s 恢复运动
    for (let i = 0; i <= 50; i++) {
      const t = i / 10;
      const luma = new Uint8Array(w * h).fill(30);
      if (t < 2.0 || t >= 4.0) {
        const bandX = (i * 5) % (w - 16);
        for (let y = 4; y < h - 4; y++) {
          for (let x = bandX; x < bandX + 16; x++) luma[y * w + x] = 220;
        }
      }
      samples.push({ frame: i * 3, timeSec: t, luma });
    }
    const pacing = analyzeMotionPacing(samples, { width: w, height: h });
    expect(pacing).toBeDefined();
    expect(pacing?.lulls.length).toBeGreaterThanOrEqual(1);
    expect(pacing?.lulls[0]?.fromSec).toBeGreaterThanOrEqual(1.9);
    expect(pacing?.lulls[0]?.toSec).toBeGreaterThanOrEqual(3.5);
    expect(pacing?.weakestWindows.length).toBeGreaterThanOrEqual(1);
    expect(pacing?.strongestWindow?.meanChangedPct).toBeGreaterThan(
      pacing?.weakestWindows[0]?.meanChangedPct ?? 0,
    );
  });
});
