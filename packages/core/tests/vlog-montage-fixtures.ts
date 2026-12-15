import {
  VlogMontageOptionsSchema,
  WorkDocumentSchema,
  type AssetRecord,
  type AssetUnderstanding,
  type VlogMontageClipInput,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { executeWorkCommand, type VlogMontageInput } from '../src/index.js';
import { asset, track, work } from './fixtures.js';

export const S = 60_000;

export const idFactory = () => {
  let n = 0;
  return () => 'montage-' + String(++n);
};

export function video(i: number, seconds: number): AssetRecord {
  return {
    ...asset,
    id: 'video-' + String(i),
    sha256: i.toString(16).padStart(64, '0'),
    durationTicks: Math.round(seconds * S),
    location: { kind: 'external', path: 'C:\\旅行\\海边' + String(i) + '.mp4' },
  };
}

export const music: AssetRecord = {
  ...asset,
  kind: 'audio',
  id: 'music',
  location: { kind: 'archived', path: 'assets/音乐.wav' },
  durationTicks: 16 * S,
};

export const ocean: AssetRecord = {
  ...music,
  id: 'ocean',
  location: { kind: 'archived', path: 'assets/浪.wav' },
  sha256: '2'.repeat(64),
};

export const bgm = {
  asset: music,
  label: '海风',
  bpm: 120,
  durationTicks: 16 * S,
  registerAsset: true,
};

export const ambience = { asset: ocean, label: '潮汐', registerAsset: true };

export const travel = [6, 10, 14, 18, 22, 26, 30, 34, 38, 42, 46, 50];

export function scene(
  seconds: number[],
  options: Record<string, unknown> = {},
  specs: Partial<VlogMontageClipInput>[] = [],
) {
  const videos = seconds.map((d, i) => video(i, d));
  const doc = work(track('main', 'main'), track('audio', 'audio'));
  doc.assets = videos;
  const clips = videos.map((item, i) => ({ asset: item, spec: { assetId: item.id, ...specs[i] } }));
  const input = {
    clips,
    bgm,
    ambience,
    idFactory: idFactory(),
    options: VlogMontageOptionsSchema.parse({ clips: clips.map((c) => c.spec), ...options }),
  };
  return { doc, input };
}

export function applyCommands(doc: WorkDocument, commands: WorkCommand[]) {
  return WorkDocumentSchema.parse(
    commands.reduce((draft, cmd) => executeWorkCommand(draft, cmd), doc),
  );
}

export function withQuality(
  item: VlogMontageInput['clips'][number],
  ranges: [number, 'good' | 'warn' | 'bad' | 'unusable'][],
) {
  let endTick = 0;
  const shots = ranges.map(([seconds, state], index) => {
    const startTick = endTick;
    endTick += seconds * S;
    return {
      index,
      startTick,
      endTick,
      score: 0,
      quality: {
        grade: state === 'unusable' ? 'bad' : state,
        issues: state === 'good' ? [] : state === 'unusable' ? ['blurry', 'unusable'] : ['blurry'],
        meanLuma: 125,
        laplacianVariance: 10,
        shadowClipRatio: 0,
        highlightClipRatio: 0,
        shakePx: 0,
        sampleCount: 10,
      },
    } satisfies AssetUnderstanding['shots'][number];
  });
  const understanding: AssetUnderstanding = {
    kind: 'video',
    sha256: item.asset.sha256,
    analyzerRevision: 1,
    qualityRevision: 1,
    analyzedAt: '2026-01-01T00:00:00Z',
    durationTicks: endTick,
    shots,
    keyframes: [],
    audio: { hasAudio: false },
    transcript: { status: 'no_audio' },
  };
  return { ...item, understanding };
}
