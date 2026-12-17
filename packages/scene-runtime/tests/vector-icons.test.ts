import { describe, expect, it, vi } from 'vitest';
import {
  drawVectorIconCanvas,
  evaluateCustomScene,
  normalizeCustomSceneSvg,
  renderVectorIconSvg,
  VECTOR_ICON_NAMES,
  VECTOR_ICONS,
} from '../src/index.js';

describe('内置零依赖 48 枚矢量图标库', () => {
  it('包含 48 枚有效 24×24 线性图标路径且只读冻结', () => {
    expect(VECTOR_ICON_NAMES).toHaveLength(48);
    expect(Object.isFrozen(VECTOR_ICON_NAMES)).toBe(true);
    expect(Object.isFrozen(VECTOR_ICONS)).toBe(true);
    for (const name of VECTOR_ICON_NAMES) {
      const paths = VECTOR_ICONS[name];
      expect(paths.length).toBeGreaterThan(0);
      for (const d of paths) {
        expect(d.trim().startsWith('M')).toBe(true);
      }
    }
  });

  it('SVG 渲染支持居中定位、属性净化与未知图标平滑回退，且通过 SVG 净化器无损保留', () => {
    const svg = renderVectorIconSvg('cpu', {
      x: 100,
      y: 200,
      size: 48,
      color: '#38bdf8',
      strokeWidth: 2,
      center: true,
    });
    expect(svg).toContain('translate(76.00 176.00)');
    expect(svg).toContain('scale(2.0000)');
    expect(svg).toContain('stroke="#38bdf8"');
    expect(normalizeCustomSceneSvg(svg)).toBe(svg);

    const fallback = renderVectorIconSvg('non_existent_icon_xyz', { size: 24 });
    expect(fallback).toContain(VECTOR_ICONS.spark[0]);

    const safe = renderVectorIconSvg('bolt', { color: '" onclick="alert(1)' });
    expect(safe).not.toContain('onclick=');
  });

  it('SVG 自定义画面求值自动注入 ctx.icon 与 ctx.icons', () => {
    const result = evaluateCustomScene(
      `export function evalFrame(ctx) {
        return '<g>' + ctx.icon('gpu', { x: 120, y: 80, size: 48, color: ctx.theme.accent, center: true }) + '<text>' + ctx.icons.length + '</text></g>';
      }`,
      {
        frameIndex: 0,
        localFrame: 0,
        totalFrames: 30,
        progress: 0,
        width: 1920,
        height: 1080,
        fps: { numerator: 30, denominator: 1 },
        theme: {
          presetId: 'cyber_dark',
          background: '#0b101b',
          foreground: '#f8fafc',
          accent: '#38bdf8',
          fontFamily: 'sans-serif',
          surfacePattern: 'dots',
          subtitleStyle: 'cinema',
        },
        props: {},
      },
    );
    expect(result.svg).toContain('translate(96.00 56.00)');
    expect(result.svg).toContain('<text>48</text>');
  });

  it('Canvas 2D 绘制助手正确保存/恢复上下文并按 Path2D 描边', () => {
    const originalPath2D = globalThis.Path2D;
    class MockPath2D {
      constructor(readonly d: string) {}
    }
    vi.stubGlobal('Path2D', MockPath2D);
    try {
      const calls: string[] = [];
      const strokedPaths: string[] = [];
      const mockCtx = {
        globalAlpha: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        lineWidth: 1,
        strokeStyle: '#000',
        fillStyle: '#000',
        save: () => calls.push('save'),
        restore: () => calls.push('restore'),
        translate: (x: number, y: number) => calls.push(`translate:${x},${y}`),
        scale: (sx: number, sy: number) => calls.push(`scale:${sx},${sy}`),
        stroke: (path: MockPath2D) => strokedPaths.push(path.d),
        fill: () => calls.push('fill'),
      } as unknown as CanvasRenderingContext2D;

      drawVectorIconCanvas(mockCtx, 'database', 200, 100, 48, {
        color: '#38bdf8',
        strokeWidth: 2.2,
        center: true,
      });

      expect(calls[0]).toBe('save');
      expect(calls[calls.length - 1]).toBe('restore');
      expect(calls).toContain('translate:176,76');
      expect(calls).toContain('scale:2,2');
      expect(strokedPaths).toEqual([...VECTOR_ICONS.database]);
    } finally {
      if (originalPath2D === undefined) {
        vi.unstubAllGlobals();
      } else {
        vi.stubGlobal('Path2D', originalPath2D);
      }
    }
  });
});
