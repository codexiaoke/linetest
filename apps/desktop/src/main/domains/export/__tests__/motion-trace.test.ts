import { describe, expect, it } from 'vitest';
import { VideoToolSchemas } from '@linetest/contracts';
import { measureMotion, traceableWindow } from '../rasterizer/motion-trace.js';

function grid(x: number, y: number) {
  const width = 68;
  const height = 96;
  const gray = new Uint8Array(width * height);

  for (let i = 0; i < 11; i++) {
    for (let j = 0; j < 11; j++) {
      gray[(y + j) * width + x + i] = (i * 67 + j * 103 + j * i * 31) % 256;
    }
  }
  return { width, height, scaleX: 2, scaleY: 2.5, gray };
}

describe('局部纹理位移', () => {
  it('按帧率限制时间跨度，拒绝重复、倒序、稀疏与超额样本', () => {
    const fps = { numerator: 30, denominator: 1 };
    expect(traceableWindow([2, 4, 8, 9], fps)).toBe(true);
    for (const bad of [
      [1, 2],
      [3, 3, 4],
      [7, 6, 8],
      [1, 6, 8],
      Array.from({ length: 17 }, (_, i) => i),
      Array.from({ length: 10 }, (_, i) => 4 * i),
    ]) {
      expect(traceableWindow(bad, fps)).toBe(false);
    }
    expect(traceableWindow([1, 4, 7], { numerator: 20_000, denominator: 1001 })).toBe(false);
  });

  it('从偶数样本中间靠后的一帧往两侧追踪，返回原画布位移', () => {
    const trace = measureMotion([grid(6, 20), grid(10, 19), grid(13, 17), grid(15, 21)]);
    expect(trace?.stepPx).toBe(3);
    expect(trace?.tracks).toHaveLength(1);
    expect(trace?.tracks[0]?.dxPx).toEqual([-14, -6, 0, 4]);
    expect(trace?.tracks[0]?.dyPx).toEqual([8, 5, 0, 10]);
  });

  it('高对比静态装饰不能占完移动纹理的取样名额', () => {
    const samples = [-4, 0, 4].map((dx) => {
      const frame = grid(20 + dx, 25);
      for (let y = 0; y < 14; y++) {
        for (let x = 0; x < frame.width; x++) {
          frame.gray[y * frame.width + x] = ((x + y) % 2) * 255;
        }
      }
      return frame;
    });
    expect(measureMotion(samples)?.tracks[0]?.dxPx).toEqual([-8, 0, 8]);
  });

  it('长窗边缘遮挡只截断该侧，不会跨过遮挡续接或丢掉中间完整动作', () => {
    const samples = Array.from({ length: 11 }, (_, i) => grid(11 + 2 * i, 20));
    samples[2]?.gray.fill(0);
    const trace = measureMotion(samples);
    expect(trace?.tracks[0]?.dxPx).toEqual([null, null, null, -8, -4, 0, 4, 8, 12, 16, 20]);
    expect(trace?.tracks[0]?.dyPx).toEqual([null, null, null, 0, 0, 0, 0, 0, 0, 0, 0]);
    const frames = samples.map((_, frameIndex) => ({
      frameIndex,
      timeSec: frameIndex / 30,
      issues: [],
    }));
    const output = VideoToolSchemas.preview_canvas.output;
    const input = {
      mode: 'frames',
      frames,
      contactSheet: { mimeType: 'image/jpeg', data: 'YQ==' },
      motionTrace: trace,
    };
    expect(output.safeParse(input).success).toBe(true);
    const track = trace?.tracks[0];
    if (!track) throw new Error('未收到遮挡后可见的轨迹');
    track.dyPx[8] = null;
    expect(output.safeParse(input).success).toBe(false);
    track.dxPx[8] = null;
    expect(output.safeParse(input).success).toBe(false);
    samples[6]?.gray.fill(0);
    expect(measureMotion(samples)).toBeUndefined();
  });

  it('分别保留上下两个不同方向的移动目标', () => {
    const trace = measureMotion(
      [-4, 0, 4].map((dx) => {
        const top = grid(20 + dx, 19);
        const bottom = grid(21 - dx, 68);
        top.gray.set(bottom.gray.subarray(48 * 68), 48 * 68);
        return top;
      }),
    );
    expect(trace?.tracks.map((t) => t.dxPx)).toEqual([
      [-8, 0, 8],
      [8, 0, -8],
    ]);
  });

  it('静止、遮挡、缺帧和搜索范围内重复图案不产生位移证据', () => {
    const ref = grid(20, 22);
    const still = grid(1, 1);
    still.gray.fill(0);
    expect(measureMotion([ref, ref, ref])).toBeUndefined();
    expect(measureMotion([still, still, still])).toBeUndefined();
    expect(measureMotion([ref, grid(22, 22), still])).toBeUndefined();
    expect(measureMotion([ref, grid(22, 22), undefined])).toBeUndefined();
    const repeated = [0, 2, 4].map((shift) => {
      const frame = grid(1, 1);
      // 整幅平铺，没有外轮廓能帮助区分相邻的同款图案。
      frame.gray.forEach((_, i) => {
        frame.gray[i] =
          ((((i % frame.width) + shift) % 7) * 37 + Math.floor(i / frame.width) * 31) % 256;
      });
      return frame;
    });
    expect(measureMotion(repeated)).toBeUndefined();
    expect(measureMotion([grid(1, 22), ref, grid(24, 22)])).toBeUndefined();
  });

  it('位移必须与实际拼图样本数和参考帧对应，不能移到别组或脱图返回', () => {
    const motionTrace = measureMotion([grid(12, 20), grid(16, 20), grid(20, 20)]);
    expect(motionTrace).toBeDefined();
    const frames = [1, 2, 3].map((frameIndex) => ({
      frameIndex,
      timeSec: frameIndex / 30,
      issues: [],
    }));
    const image = { mimeType: 'image/jpeg', data: 'YQ==' };
    const output = VideoToolSchemas.preview_canvas.output;
    const input = { mode: 'range', frames, contactSheet: image, motionTrace };
    expect(output.safeParse(input).success).toBe(true);
    expect(output.safeParse({ ...input, frames: frames.slice(1) }).success).toBe(false);
    expect(output.safeParse({ ...input, contactSheet: undefined }).success).toBe(false);
    const group = { frameCount: 3, region: [0, 0, 0.5, 1], image, motionTrace };
    const batch = { mode: 'batch', frames: [...frames, ...frames], sheets: [group, group] };
    expect(output.safeParse(batch).success).toBe(true);
    expect(output.safeParse({ ...batch, motionTrace }).success).toBe(false);
    expect(
      output.safeParse({ ...batch, sheets: [{ ...group, region: undefined }, group] }).success,
    ).toBe(false);
    const track = motionTrace?.tracks[0];
    expect(
      output.safeParse({
        ...input,
        motionTrace: { ...motionTrace, tracks: [{ ...track, dyPx: [0, 1, 2] }] },
      }).success,
    ).toBe(false);
  });
});
