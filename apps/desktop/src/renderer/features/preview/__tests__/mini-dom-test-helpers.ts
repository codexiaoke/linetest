import { TICKS_PER_SECOND } from '@linetest/contracts';
import {
  prepareWorkScenes,
  type EvaluatedFrame,
  type ProjectedWork,
} from '@linetest/scene-runtime';

export {
  flushMicrotasks,
  installReactDomShim,
  restoreReactDomShim,
  type ControllableVideo,
  type MiniNode,
} from '../../../shared/testing/mini-dom';

export function makeVideoWorkAndFrame(assetId: string, sha256: string, sourceFrame = 1) {
  const visualTheme = {
    background: '#000000',
    foreground: '#ffffff',
    accent: '#3b82f6',
    fontFamily: 'sans-serif',
  } as const;
  const work: ProjectedWork = {
    schemaVersion: 1,
    metadata: { id: 'work-react', title: 'React 代理恢复测试' },
    aspectRatio: '16:9',
    fps: { numerator: 30, denominator: 1 },
    visualTheme,
    assets: [
      {
        id: assetId,
        kind: 'video',
        sha256,
        licenseStatus: 'owned',
        location: { kind: 'archived', path: 'assets/demo.mp4' },
      },
    ],
    tracks: [],
    transitions: [],
    annotations: [],
    audioMix: { duckingEnabled: true, duckingGainDb: -8 },
    pronunciationDict: [],
  };
  const fullBox = { x: 0, y: 0, width: 1920, height: 1080 };
  const evaluated: EvaluatedFrame = {
    frameIndex: sourceFrame,
    tick: sourceFrame * 2000,
    viewport: { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 },
    theme: visualTheme,
    layers: [
      {
        clipId: 'clip-1',
        trackId: 'track-main',
        trackKind: 'main',
        kind: 'media',
        box: fullBox,
        rotationDegrees: 0,
        opacity: 1,
        blendMode: 'normal',
        offsetX: 0,
        offsetY: 0,
        wipe: 0,
        transitionScale: 1,
        elements: [],
        effects: [],
        media: {
          assetId,
          sourceFrame,
          sourceTick: sourceFrame * 2000,
          fit: 'contain',
          crop: { x: 0, y: 0, width: 1, height: 1 },
          imageBox: fullBox,
          visibleBox: fullBox,
          backgroundBox: fullBox,
        },
      },
    ],
  };
  return { work, evaluated };
}

export async function createPreviewWork(id: string, htmlPath?: string) {
  const assetId = `vid-${id}`;
  const durationTicks = 20 * TICKS_PER_SECOND;
  const work: ProjectedWork = {
    schemaVersion: 1,
    metadata: { id: `work-${id}`, title: `旧帧滞留测试-${id}` },
    aspectRatio: '16:9',
    fps: { numerator: 30, denominator: 1 },
    visualTheme: {
      background: '#000000',
      foreground: '#ffffff',
      accent: '#3b82f6',
      fontFamily: 'sans-serif',
    },
    assets: [
      {
        id: assetId,
        kind: 'video',
        sha256: 'a'.repeat(64),
        durationTicks,
        licenseStatus: 'owned',
        location: { kind: 'archived', path: 'assets/demo.mp4' },
      },
    ],
    tracks: [
      {
        id: 'main',
        kind: 'main',
        title: '主画',
        clips: [
          {
            id: 'clip-1',
            title: '视频片段',
            range: { startTick: 0, endTick: durationTicks },
            cues: [],
            aspectOverrides: {},
            activeTakeId: 'take-1',
            takes: [
              {
                id: 'take-1',
                label: '原片',
                payload: htmlPath
                  ? { kind: 'custom_scene', runtime: 'html', path: htmlPath, props: {} }
                  : { kind: 'media', assetId, stream: 'visual' },
              },
            ],
            locks: { locked: false, elementIds: [] },
            effects: [],
            provenance: [],
          },
        ],
      },
    ],
    transitions: [],
    annotations: [],
    audioMix: { duckingEnabled: true, duckingGainDb: -8 },
    pronunciationDict: [],
  };
  const timeline = {
    clips: [
      {
        clipId: 'clip-1',
        trackId: 'main',
        range: { startTick: 0, endTick: durationTicks },
        startFrame: 0,
        endFrame: 600,
      },
    ],
    unresolved: [],
  };
  return { assetId, work, scene: await prepareWorkScenes(work, timeline), timeline };
}
