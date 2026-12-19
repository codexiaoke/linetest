import { ProjectedWorkSchema } from '@linetest/contracts';
import { describe, expect, it } from 'vitest';
import {
  composeFrame,
  hashStableSeed,
  mergeMediaSources,
  prepareWorkScenes,
  type CustomSceneSources,
  type MediaClicks,
  type MediaFrameImages,
  type MediaSource,
} from '../src/index.js';
import { action, clip, theme, timelineFor, track, wide } from './fixtures.js';

/** 1×1 合成 PNG（纯字节夹具，不触碰外部磁盘）。 */
const SYNTHETIC_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQMHAAAAEEAJGibWOuAAAAAElFTkSuQmCC';

/** SVG 自定义画面纯函数源码：仅依赖帧进度与视口尺寸，不含挂钟或随机数。 */
const CUSTOM_SVG_SOURCE = `
export function renderFrame(ctx) {
  const barW = Math.round(ctx.width * 0.4 * (0.2 + 0.8 * ctx.progress));
  const y = Math.round(ctx.height * 0.42);
  const x = Math.round(ctx.width * 0.3);
  return {
    svg: '<g data-custom="svg-meter">'
      + '<rect x="' + x + '" y="' + y + '" width="' + barW + '" height="48" rx="8" fill="' + ctx.theme.accent + '"/>'
      + '<text x="' + (x + 16) + '" y="' + (y + 30) + '" fill="' + ctx.theme.foreground + '" font-size="22">'
      + String(ctx.props.label ?? '') + ' #' + ctx.localFrame
      + '</text></g>',
    elements: [
      { id: 'meter-bar', box: { x, y, width: Math.max(1, barW), height: 48 } },
    ],
  };
}
`;

const CUSTOM_SCENES: CustomSceneSources = {
  'scenes/meter.ts': CUSTOM_SVG_SOURCE,
};

const MEDIA_SIZES: Readonly<Record<string, MediaSource>> = {
  poster: { widthPx: 1280, heightPx: 720 },
};

const MEDIA_FRAMES: MediaFrameImages = {
  poster: { 0: SYNTHETIC_PNG },
};

const MEDIA_CLICKS: MediaClicks = {
  intro: [
    { tick: 0, x: 0.25, y: 0.7 },
    { tick: 42000, x: 0.55, y: 0.35 },
  ],
};

/**
 * 覆盖面广的合成回归作品（6 秒 @ 30fps = 180 帧，tick 0..360000）：
 * - 主画轨：视觉原语镜头（代码步进、图谱、矩阵、卡片）-> 图片素材镜头 -> SVG 自定义画面镜头；
 * - 旁白轨：包含 `**关键词**` 行内高亮的双句字幕；
 * - 转场：`fade` 与 `wipe`；
 * - 特效：`zoom`、`annotation`、`focus` 与 `highlight` 动作。
 */
function regressionWork() {
  const intro = clip(
    'intro',
    {
      kind: 'primitive_scene',
      objects: [
        {
          kind: 'code_stepper',
          id: 'code',
          morphId: 'shared-focus',
          language: 'typescript',
          steps: ['const frame = 0;\nrender(frame);', 'const frame = next();\ncompose(frame);'],
        },
        {
          kind: 'diagram_graph',
          id: 'graph',
          nodes: [
            { id: 'prep', label: '准备固化' },
            { id: 'eval', label: '纯帧求值' },
          ],
          edges: [{ id: 'flow', from: 'prep', to: 'eval', label: '帧号' }],
        },
        {
          kind: 'matrix_grid',
          id: 'matrix',
          cells: [
            [1, 2],
            [3, 4],
          ],
        },
      ],
      actions: [
        action('code', 'step', {}, 36000),
        action('matrix', 'highlight', { row: 0, column: 1 }, 24000),
        action('graph', 'connect', { edgeId: 'flow' }, 12000),
      ],
    },
    0,
    120000,
    {
      effects: [
        {
          id: 'zoom-in',
          kind: 'zoom',
          scale: 1.25,
          region: { x: 0.12, y: 0.12, width: 0.52, height: 0.45 },
          range: { startTick: 10000, endTick: 96000 },
        },
        {
          id: 'pen-circle',
          kind: 'annotation',
          shape: 'circle',
          targetElementId: 'code',
          region: { x: 0, y: 0, width: 1, height: 1 },
          range: { startTick: 20000, endTick: 110000 },
        },
      ],
    },
  );

  const mediaShot = clip(
    'media-shot',
    {
      kind: 'media',
      assetId: 'poster',
      stream: 'visual',
    },
    120000,
    240000,
    {
      effects: [
        {
          id: 'focus-region',
          kind: 'focus',
          region: { x: 0.2, y: 0.2, width: 0.6, height: 0.5 },
          dim: 0.45,
          range: { startTick: 12000, endTick: 96000 },
        },
      ],
    },
  );

  const customShot = clip(
    'custom-shot',
    {
      kind: 'custom_scene',
      runtime: 'svg',
      path: 'scenes/meter.ts',
      props: { label: 'SYNC' },
    },
    240000,
    360000,
  );

  const subtitleA = clip(
    'voice-a',
    {
      kind: 'narration',
      text: '先验证**确定性管线**，再比对**预览与导出**。',
      words: [
        { id: 'w1', text: '先验证', startTick: 0, endTick: 30000 },
        { id: 'w2', text: '确定性管线', startTick: 30000, endTick: 90000 },
        { id: 'w3', text: '预览与导出', startTick: 90000, endTick: 150000 },
      ],
    },
    0,
    180000,
  );

  const subtitleB = clip(
    'voice-b',
    {
      kind: 'narration',
      text: '所有**自定义画面**与素材共享同一合成器。',
      words: [],
    },
    180000,
    360000,
  );

  return ProjectedWorkSchema.parse({
    schemaVersion: 1,
    metadata: { id: 'regression-lesson', title: '帧一致性回归作品' },
    aspectRatio: '16:9',
    fps: { numerator: 30, denominator: 1 },
    visualTheme: { ...theme, subtitleStyle: 'cinema' },
    tracks: [track('voice', subtitleA, subtitleB), track('main', intro, mediaShot, customShot)],
    transitions: [
      {
        id: 'tr-fade',
        kind: 'fade',
        durationTicks: 36000,
        fromClipId: 'intro',
        toClipId: 'media-shot',
      },
      {
        id: 'tr-wipe',
        kind: 'wipe',
        direction: 'left',
        durationTicks: 30000,
        fromClipId: 'media-shot',
        toClipId: 'custom-shot',
      },
    ],
    annotations: [],
    assets: [
      {
        id: 'video',
        sha256: 'a'.repeat(64),
        kind: 'video',
        location: { kind: 'archived', path: 'assets/test.mp4' },
        licenseStatus: 'owned',
      },
      {
        id: 'poster',
        sha256: 'b'.repeat(64),
        kind: 'image',
        location: { kind: 'archived', path: 'assets/poster.png' },
        licenseStatus: 'owned',
      },
    ],
  });
}

/** 固定抽样帧表：覆盖开头、原语与特效、首段转场中点、素材层、二段转场中点、自定义 SVG 及结尾。 */
const SAMPLE_FRAMES = [0, 11, 37, 54, 60, 69, 75, 98, 116, 124, 128, 149, 179] as const;

/** 固定乱序访问表：与顺序遍历对照，证明无跨帧隐藏状态。 */
const SCRAMBLED_FRAMES = [179, 54, 149, 0, 116, 69, 37, 98, 11, 124, 75, 128, 60] as const;

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

describe('预览与导出帧合成一致性回归', () => {
  it('两次独立准备与合成在全部抽样帧产出完全一致的 HTML SHA-256 并匹配基线快照', async () => {
    const workA = regressionWork();
    const workB = regressionWork();
    const preparedA = await prepareWorkScenes(workA, timelineFor(workA));
    const preparedB = await prepareWorkScenes(workB, timelineFor(workB));

    const hashesA: Record<string, string> = {};
    const hashesB: Record<string, string> = {};

    for (const frameIndex of SAMPLE_FRAMES) {
      const a = composeFrame({
        prepared: preparedA,
        frameIndex,
        viewport: wide,
        mediaClicks: MEDIA_CLICKS,
        customScenes: CUSTOM_SCENES,
        mediaSizes: MEDIA_SIZES,
        mediaFrames: MEDIA_FRAMES,
        normalizeTimeMetadata: false,
      });
      const b = composeFrame({
        prepared: preparedB,
        frameIndex,
        viewport: wide,
        mediaClicks: MEDIA_CLICKS,
        customScenes: CUSTOM_SCENES,
        mediaSizes: MEDIA_SIZES,
        mediaFrames: MEDIA_FRAMES,
        normalizeTimeMetadata: false,
      });

      expect(a.frame).toStrictEqual(b.frame);
      expect(a.issues).toStrictEqual(b.issues);
      expect(a.html).toBe(b.html);

      const digestA = await sha256Hex(a.html);
      const digestB = await sha256Hex(b.html);
      expect(digestA).toBe(digestB);

      hashesA[`frame_${String(frameIndex).padStart(3, '0')}`] = digestA;
      hashesB[`frame_${String(frameIndex).padStart(3, '0')}`] = digestB;
    }

    // 确认夹具真正命中了高亮字幕、合成图片帧与自定义 SVG。
    const mediaFrameHtml = composeFrame({
      prepared: preparedA,
      frameIndex: 75,
      viewport: wide,
      mediaClicks: MEDIA_CLICKS,
      customScenes: CUSTOM_SCENES,
      mediaSizes: MEDIA_SIZES,
      mediaFrames: MEDIA_FRAMES,
    }).html;
    expect(mediaFrameHtml).toContain(SYNTHETIC_PNG);
    expect(mediaFrameHtml).toContain('确定性管线');

    const customFrameHtml = composeFrame({
      prepared: preparedA,
      frameIndex: 149,
      viewport: wide,
      mediaClicks: MEDIA_CLICKS,
      customScenes: CUSTOM_SCENES,
      mediaSizes: MEDIA_SIZES,
      mediaFrames: MEDIA_FRAMES,
    }).html;
    expect(customFrameHtml).toContain('data-custom="svg-meter"');
    expect(customFrameHtml).toContain('SYNC #29');

    expect(hashesA).toStrictEqual(hashesB);
    expect(hashesA).toMatchSnapshot();
  });

  it('顺序逐帧求值与倒序/乱序跳跃求值产出逐字节一致的 HTML，无跨帧隐藏状态', async () => {
    const work = regressionWork();
    const prepared = await prepareWorkScenes(work, timelineFor(work));
    const sequential = new Map<number, string>();

    for (let frameIndex = 0; frameIndex < 180; frameIndex++) {
      const { html } = composeFrame({
        prepared,
        frameIndex,
        viewport: wide,
        mediaClicks: MEDIA_CLICKS,
        customScenes: CUSTOM_SCENES,
        mediaSizes: MEDIA_SIZES,
        mediaFrames: MEDIA_FRAMES,
      });
      if ((SAMPLE_FRAMES as readonly number[]).includes(frameIndex)) {
        sequential.set(frameIndex, html);
      }
    }

    for (const frameIndex of SCRAMBLED_FRAMES) {
      const { html } = composeFrame({
        prepared,
        frameIndex,
        viewport: wide,
        mediaClicks: MEDIA_CLICKS,
        customScenes: CUSTOM_SCENES,
        mediaSizes: MEDIA_SIZES,
        mediaFrames: MEDIA_FRAMES,
      });
      expect(html).toBe(sequential.get(frameIndex));
    }

    for (const frameIndex of [...SAMPLE_FRAMES].reverse()) {
      const { html } = composeFrame({
        prepared,
        frameIndex,
        viewport: wide,
        mediaClicks: MEDIA_CLICKS,
        customScenes: CUSTOM_SCENES,
        mediaSizes: MEDIA_SIZES,
        mediaFrames: MEDIA_FRAMES,
      });
      expect(html).toBe(sequential.get(frameIndex));
    }
  });

  it('同一输入下预览与导出选项的求值与质检完全一致，HTML 仅在 SVG 内部 ID 前缀不同', async () => {
    const work = regressionWork();
    const prepared = await prepareWorkScenes(work, timelineFor(work));

    for (const frameIndex of SAMPLE_FRAMES) {
      const preview = composeFrame({
        prepared,
        frameIndex,
        viewport: wide,
        mediaClicks: MEDIA_CLICKS,
        customScenes: CUSTOM_SCENES,
        mediaSizes: MEDIA_SIZES,
        mediaFrames: MEDIA_FRAMES,
        normalizeTimeMetadata: false,
      });
      const exported = composeFrame({
        prepared,
        frameIndex,
        viewport: wide,
        mediaClicks: MEDIA_CLICKS,
        customScenes: CUSTOM_SCENES,
        mediaSizes: MEDIA_SIZES,
        mediaFrames: MEDIA_FRAMES,
        normalizeTimeMetadata: true,
      });

      expect(exported.frame).toStrictEqual(preview.frame);
      expect(exported.issues).toStrictEqual(preview.issues);

      const previewPrefix = 'lt' + hashStableSeed(JSON.stringify(preview.frame)).toString(36) + 'l';
      const exportPrefix =
        'lt' +
        hashStableSeed(JSON.stringify({ ...preview.frame, frameIndex: 0, tick: 0 })).toString(36) +
        'l';

      expect(preview.html).toContain(previewPrefix);
      expect(exported.html).toContain(exportPrefix);

      if (frameIndex === 0) {
        expect(exported.html).toBe(preview.html);
      } else {
        // 仅把预览 SVG 内部命名空间前缀替换为导出前缀后，两段 HTML 必须逐字节一致。
        expect(preview.html.replaceAll(previewPrefix, exportPrefix)).toBe(exported.html);
      }
    }
  });

  it('mergeMediaSources 浅合并保留原有 durationTicks 与 fps，不修改输入准备态', async () => {
    const work = regressionWork();
    const prepared = await prepareWorkScenes(work, timelineFor(work), {
      mediaSources: {
        video: {
          widthPx: 1920,
          heightPx: 1080,
          durationTicks: 300000,
          fps: { numerator: 60, denominator: 1 },
        },
      },
    });
    const before = JSON.stringify(prepared);

    const same = mergeMediaSources(prepared, {});
    expect(same).toBe(prepared);

    const merged = mergeMediaSources(prepared, {
      video: { widthPx: 1280, heightPx: 720 },
      poster: { widthPx: 640, heightPx: 360 },
    });

    expect(merged.mediaSources['video']).toEqual({
      widthPx: 1280,
      heightPx: 720,
      durationTicks: 300000,
      fps: { numerator: 60, denominator: 1 },
    });
    expect(merged.mediaSources['poster']).toEqual({ widthPx: 640, heightPx: 360 });
    expect(Object.getPrototypeOf(merged.mediaSources)).toBeNull();
    expect(JSON.stringify(prepared)).toBe(before);
  });
});
