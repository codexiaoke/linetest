import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WORK_VISUAL_THEME,
  TICKS_PER_SECOND,
  type WorkDocument,
} from '@linetest/contracts';
import {
  MOTION_TOOLKIT,
  applyPose,
  composeFrame,
  createAudioReactive,
  dampedOscillator,
  exchangeSlot,
  fitPose,
  prepareWorkScenes,
  rowOffsets,
  textLineSlots,
} from '../src/index.js';

describe('scene-runtime: 动效与排版工艺原语（rowOffsets / fitPose / exchangeSlot / textLineSlots）', () => {
  it('rowOffsets 保持顺序与最小间距且最小化偏移，支持 center 与 limits', () => {
    const edges: [number, number][] = [
      [180, 312],
      [306, 482],
      [616, 725],
    ];
    const dx = rowOffsets(edges, 24, { limits: [80, 880] });
    const placed = edges.map(([l, r], i) => [l + (dx[i] ?? 0), r + (dx[i] ?? 0)] as const);
    expect((placed[1]?.[0] ?? 0) - (placed[0]?.[1] ?? 0)).toBeGreaterThanOrEqual(24 - 1e-6);
    expect((placed[2]?.[0] ?? 0) - (placed[1]?.[1] ?? 0)).toBeGreaterThanOrEqual(24 - 1e-6);
    expect(placed[0]?.[0] ?? 0).toBeGreaterThanOrEqual(80 - 1e-6);
    expect(placed[2]?.[1] ?? Infinity).toBeLessThanOrEqual(880 + 1e-6);

    const centeredDx = rowOffsets(edges, 24, { center: 480, limits: [80, 880] });
    const centered = edges.map(([l, r], i) => [l + (centeredDx[i] ?? 0), r + (centeredDx[i] ?? 0)]);
    const mid = ((centered[0]?.[0] ?? 0) + (centered[2]?.[1] ?? 0)) / 2;
    expect(mid).toBeCloseTo(480, 4);
    expect(() => rowOffsets(edges, 24, { limits: [0, 300] })).toThrow(RangeError);
  });

  it('fitPose 与 applyPose 精确还原 2D 平移、缩放与旋转', () => {
    const local: [number, number][] = [
      [0, 0],
      [100, 0],
      [100, 50],
    ];
    const angle = Math.PI / 6;
    const scale = 2.5;
    const tx = 320;
    const ty = 140;
    const screen = local.map(([x, y]): [number, number] => [
      tx + scale * (Math.cos(angle) * x - Math.sin(angle) * y),
      ty + scale * (Math.sin(angle) * x + Math.cos(angle) * y),
    ]);
    const pose = fitPose(local, screen);
    expect(pose.scale).toBeCloseTo(scale, 5);
    expect(pose.angle).toBeCloseTo(angle, 5);
    expect(pose.x).toBeCloseTo(tx, 5);
    expect(pose.y).toBeCloseTo(ty, 5);
    const mapped = applyPose(pose, [50, 25]);
    expect(mapped[0]).toBeCloseTo(tx + scale * (Math.cos(angle) * 50 - Math.sin(angle) * 25), 4);
    expect(mapped[1]).toBeCloseTo(ty + scale * (Math.sin(angle) * 50 + Math.cos(angle) * 25), 4);
  });

  it('exchangeSlot 与 textLineSlots 在切点前撑开空间并在切点后回落到新宽度', () => {
    const before = exchangeSlot(0.2, 100, 220, { cutAt: 0.45, clearance: 20 });
    const mid = exchangeSlot(0.45, 100, 220, { cutAt: 0.45, clearance: 20 });
    const after = exchangeSlot(1, 100, 220, { cutAt: 0.45, clearance: 20 });
    expect(before.switched).toBe(false);
    expect(before.width).toBeGreaterThan(100);
    expect(mid.switched).toBe(true);
    expect(mid.width).toBeCloseTo(240, 4);
    expect(after.switched).toBe(true);
    expect(after.width).toBeCloseTo(220, 4);
    expect(after.resolve).toBe(1);

    const slots = textLineSlots([120, mid.width, 140], 960, 24, [160, 1760]);
    expect(slots).toHaveLength(3);
    expect(((slots[0]?.left ?? 0) + (slots[2]?.right ?? 0)) / 2).toBeCloseTo(960, 4);
    expect((slots[1]?.left ?? 0) - (slots[0]?.right ?? 0)).toBeCloseTo(24, 4);
  });

  it('dampedOscillator 与 createAudioReactive 满足纯帧确定性且呈现欠阻尼过冲回弹', () => {
    const impulse = Array.from({ length: 120 }, (_, i) => (i >= 10 && i < 20 ? 1 : 0));
    const atRest = dampedOscillator(impulse, 60, 0.05);
    const peak = dampedOscillator(impulse, 60, 0.28, { hz: 6, damping: 0.35 });
    const repeat = dampedOscillator(impulse, 60, 0.28, { hz: 6, damping: 0.35 });
    expect(atRest).toBe(0);
    expect(peak).toBeGreaterThan(0.5);
    expect(repeat).toBe(peak);

    const envelope = { sampleRateHz: 60, full: impulse, bass: impulse };
    const reactive = createAudioReactive(envelope, 0, 0.25);
    expect(reactive.available).toBe(true);
    expect(reactive.energy('bass')).toBeCloseTo(1, 4);
    expect(reactive.flex('bass', { hz: 6, damping: 0.35 })).toBeGreaterThan(0.3);

    const silent = createAudioReactive(undefined, 0, 0.25);
    expect(silent.available).toBe(false);
    expect(silent.energy()).toBe(0);
    expect(silent.flex()).toBe(0);
    expect(MOTION_TOOLKIT.rowOffsets).toBe(rowOffsets);
  });
});

function twoClipWork(kind: 'coarse_cut' | 'split_seam' | 'moving_bands'): WorkDocument {
  return {
    schemaVersion: 1,
    metadata: {
      id: 'w-craft',
      title: '转场验证',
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
            range: { startTick: 0, endTick: TICKS_PER_SECOND },
            activeTakeId: 't1',
            takes: [
              {
                id: 't1',
                label: '自定义',
                payload: { kind: 'custom_scene', runtime: 'svg', path: 'scenes/a.ts', props: {} },
              },
            ],
            cues: [],
            effects: [],
            provenance: [],
            locks: { locked: false, elementIds: [] },
            aspectOverrides: {},
          },
          {
            id: 'c2',
            title: '第二幕',
            range: { startTick: TICKS_PER_SECOND, endTick: 2 * TICKS_PER_SECOND },
            activeTakeId: 't2',
            takes: [
              {
                id: 't2',
                label: '自定义',
                payload: { kind: 'custom_scene', runtime: 'svg', path: 'scenes/b.ts', props: {} },
              },
            ],
            cues: [],
            effects: [],
            provenance: [],
            locks: { locked: false, elementIds: [] },
            aspectOverrides: {},
          },
        ],
      },
    ],
    transitions: [
      {
        id: 'tr1',
        fromClipId: 'c1',
        toClipId: 'c2',
        kind,
        durationTicks: Math.round(0.4 * TICKS_PER_SECOND),
      },
    ],
    annotations: [],
    pronunciationDict: [],
    variables: [],
    cuts: [],
  };
}

const twoClipTimeline = {
  clips: [
    {
      clipId: 'c1',
      trackId: 'main',
      range: { startTick: 0, endTick: TICKS_PER_SECOND },
      startFrame: 0,
      endFrame: 30,
    },
    {
      clipId: 'c2',
      trackId: 'main',
      range: { startTick: TICKS_PER_SECOND, endTick: 2 * TICKS_PER_SECOND },
      startFrame: 30,
      endFrame: 60,
    },
  ],
  unresolved: [],
};

describe('scene-runtime: 内容驱动转场（coarse_cut / split_seam / moving_bands）与 ctx.audio 注入', () => {
  const customScenes = {
    'scenes/a.ts':
      'export function renderFrame(ctx){const e=ctx.audio.energy("bass");return `<rect width="${100+e*200}" height="100" fill="#2563eb"/>`}',
    'scenes/b.ts':
      'export function renderFrame(ctx){const v=ctx.motion.exchangeSlot(ctx.progress,80,180);return `<rect width="${v.width}" height="120" fill="#10b981"/>`}',
  };

  it('coarse_cut 前半程粗化前镜并隐藏后镜，后半程硬切至后镜逐步清晰，绝不同屏叠加', async () => {
    const work = twoClipWork('coarse_cut');
    const prepared = await prepareWorkScenes(work, twoClipTimeline, {
      audioEnvelope: { sampleRateHz: 60, full: Array(120).fill(0.8), bass: Array(120).fill(0.5) },
    });
    const viewport = { aspectRatio: '16:9' as const, widthPx: 1280, heightPx: 720 };
    const early = composeFrame({ prepared, frameIndex: 32, viewport, customScenes });
    const late = composeFrame({ prepared, frameIndex: 38, viewport, customScenes });
    expect(early.frame.layers.find((l) => l.clipId === 'c1')?.transitionPixelate).toBeGreaterThan(
      1,
    );
    expect(early.frame.layers.find((l) => l.clipId === 'c2')?.opacity).toBe(0);
    expect(early.html).toContain('feMorphology');
    expect(early.html).toContain('width="200"');
    expect(late.frame.layers.find((l) => l.clipId === 'c1')?.opacity).toBe(0);
    expect(late.frame.layers.find((l) => l.clipId === 'c2')?.transitionPixelate).toBeGreaterThan(1);
  });

  it('split_seam 与 moving_bands 输出对应的 SVG 裁剪路径与多条带矩形', async () => {
    const viewport = { aspectRatio: '16:9' as const, widthPx: 1280, heightPx: 720 };
    const splitWork = twoClipWork('split_seam');
    const splitPrep = await prepareWorkScenes(splitWork, twoClipTimeline);
    const splitMid = composeFrame({ prepared: splitPrep, frameIndex: 36, viewport, customScenes });
    expect(splitMid.frame.layers.find((l) => l.clipId === 'c2')?.transitionClipPath).toContain('Q');
    expect(splitMid.html).toContain('<clipPath');

    const bandsWork = twoClipWork('moving_bands');
    const bandsPrep = await prepareWorkScenes(bandsWork, twoClipTimeline);
    const bandsMid = composeFrame({ prepared: bandsPrep, frameIndex: 36, viewport, customScenes });
    const rects = bandsMid.frame.layers.find((l) => l.clipId === 'c2')?.transitionClipRects ?? [];
    expect(rects.length).toBeGreaterThanOrEqual(3);
    expect(bandsMid.html).toContain('<clipPath');
  });
});
