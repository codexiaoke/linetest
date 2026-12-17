import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  ClipSchema,
  VideoToolSchemas,
  WORK_VISUAL_THEME_PRESETS,
  WorkDocumentSchema,
  type TransitionSpec,
  type VideoToolName,
  type TrackKind,
} from '@linetest/contracts';
import { prepareWorkScenes } from '@linetest/scene-runtime';
import { JobQueue } from '../../infra/job-queue.js';
import { planAudioInputs } from '../../domains/export/media-exporter.js';
import { basicDomain, coreDomain, unavailableFrames } from '../../infra/ports.js';
import { SessionLog } from '../../domains/work/storage/session-log.js';
import { videoTool } from '../../agent/video-tools/video-tools.js';
import { WorkEditor } from '../../domains/work/editor/work-editor.js';
import { WorkRepository } from '../../domains/work/storage/work-repository.js';

function clip(id: string, startTick: number, payload: unknown) {
  return ClipSchema.parse({
    id,
    title: id,
    range: { startTick, endTick: startTick + 60_000 },
    activeTakeId: 'a',
    takes: [{ id: 'a', label: 'A', payload }],
  });
}

function sceneEffects() {
  const region = { x: 0.2, y: 0.1, width: 0.5, height: 0.3 };
  const range = { startTick: 0, endTick: 30_000 };
  return [
    {
      id: 'zoom',
      kind: 'zoom',
      range,
      region,
      scale: 1.5,
      enterFraction: 0.2,
      exitFraction: 0.3,
      easing: 'snappy',
    },
    ...['highlighter', 'brace', 'stamp'].map((shape) => ({
      id: shape,
      kind: 'annotation',
      shape,
      range,
      region,
      label: '重点',
      color: '#d97706',
    })),
  ];
}

function sceneTransitions(ids: string[]) {
  return ['zoom_dissolve', 'dip_black', 'dip_white'].map((kind, i) => ({
    kind,
    id: kind,
    fromClipId: ids[i],
    toClipId: ids[i + 1],
    direction: 'up',
    durationTicks: 18_000,
    audioOffsetTicks: i === 0 ? -12_000 : 6000,
  }));
}

it.each([
  ['生产', coreDomain],
  ['桩', basicDomain],
] as const)('%s内核接受主题、镜头特效和转场修改卡后写入清单', async (_, domain) => {
  const root = mkdtempSync(join(tmpdir(), 'lt-stage2-'));
  const work = domain.create('演示', '16:9');
  const main = work.tracks.find((t) => t.kind === 'main');
  if (!main) throw new Error('缺少主画轨');
  const repo = WorkRepository.create(root, work);
  const editor = new WorkEditor({
    repo,
    log: new SessionLog(repo.index, () => {}),
    domain,
    changed: () => {},
  });
  const queue = new JobQueue();
  const call = (name: VideoToolName, input: unknown) =>
    videoTool({
      editor,
      queue,
      frames: unavailableFrames,
      name,
      input,
      request: new AbortController().signal,
    });
  const disk = () =>
    WorkDocumentSchema.parse(JSON.parse(readFileSync(join(root, 'linetest.json'), 'utf8')));
  const propose = async (input: unknown) => {
    const result = VideoToolSchemas.edit_timeline.output.parse(await call('edit_timeline', input));
    if (!('card' in result)) throw new Error('未生成时间轴修改卡');
    const { card } = result;
    expect(card.status).toBe('pending');
    return card.cardId;
  };
  try {
    const ids: string[] = [];
    for (let atSec = 0; atSec < 4; atSec++) {
      const { card, clipId } = VideoToolSchemas.write_scene.output.parse(
        await call('write_scene', {
          track: main.id,
          atSec,
          durationSec: 1,
          title: '镜头' + atSec,
          code: 'export function renderFrame() { return { html: "<div>片头</div>" } }',
        }),
      );
      editor.review(card.cardId, 'accept');
      ids.push(clipId);
    }
    const theme = WORK_VISUAL_THEME_PRESETS[2].theme;
    const card = await propose({
      summary: '切换工程蓝图',
      ops: [{ op: 'set_style', visualTheme: theme }],
    });
    expect(disk().visualTheme).toEqual(work.visualTheme);
    editor.review(card, 'accept');
    expect(disk().visualTheme).toEqual(theme);
    const effects = sceneEffects();
    for (const effect of effects)
      editor.review(
        await propose({
          summary: '强化细节',
          commands: [{ type: 'add_effect', clipId: ids[0], effect }],
        }),
        'accept',
      );
    const transitions = sceneTransitions(ids);
    for (const transition of transitions)
      editor.review(
        await propose({
          summary: '镜间转场',
          commands: [{ type: 'add_transition', transition }],
        }),
        'accept',
      );
    expect(disk().tracks.find((t) => t.id === main.id)?.clips[0]?.effects).toEqual(effects);
    expect(disk().transitions).toEqual(transitions);
  } finally {
    queue.close();
    repo.close();
    rmSync(root, { recursive: true, force: true });
  }
});

interface AudioPlanOptions {
  offset?: number | undefined;
  sourceStart?: number;
  assetDuration?: number | null;
  kind?: TrackKind;
  secondStart?: number;
  narration?: boolean;
  sourceDuration?: number;
}

async function audioPlan(options: AudioPlanOptions = {}) {
  const {
    offset,
    sourceStart = 30_000,
    assetDuration = 180_000,
    kind = 'audio',
    secondStart = 60_000,
    narration = false,
    sourceDuration = 60_000,
  } = options;
  const work = coreDomain.create('音频取段', '16:9');
  const track = work.tracks.find((t) => t.kind === kind);
  if (!track) throw new Error('缺少测试轨道：' + kind);
  work.assets.push({
    id: 'a',
    kind: 'audio',
    sha256: 'b'.repeat(64),
    ...(assetDuration !== null && { durationTicks: assetDuration }),
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/a.wav' },
  });
  const payload = {
    ...(narration
      ? { kind: 'narration', text: '口播', words: [] }
      : { kind: 'media', stream: 'audio' }),
    assetId: 'a',
    sourceRange: { startTick: sourceStart, endTick: sourceStart + sourceDuration },
  };
  const to = clip('to', secondStart, payload);
  to.effects.push({
    id: 'gain',
    kind: 'gain',
    range: { startTick: 0, endTick: 15_000 },
    gainDb: -6,
  });
  track.clips.push(clip('from', 0, payload), to);
  const transition: TransitionSpec = {
    id: 't',
    kind: 'cut',
    fromClipId: 'from',
    toClipId: 'to',
    durationTicks: 0,
  };
  if (offset !== undefined) transition.audioOffsetTicks = offset;
  work.transitions.push(transition);
  return planAudioInputs(work, await prepareWorkScenes(work, coreDomain.resolve(work)));
}

it.each(['audio', 'voice'] as const)(
  '%s 同轨相接时 J-cut 提前入点并维持增益时刻，L-cut 延长前镜',
  async (kind) => {
    const base = await audioPlan({ sourceStart: 30_000, assetDuration: 180_000, kind });
    const j = await audioPlan({
      offset: -12_001,
      sourceStart: 30_000,
      assetDuration: 180_000,
      kind,
    });
    expect(j[0]).toEqual(base[0]);
    expect(j[1]).toMatchObject({
      startSeconds: 47_999 / 60_000,
      sourceStartSeconds: 17_999 / 60_000,
      durationSeconds: 72_001 / 60_000,
      sourceDurationSeconds: 72_001 / 60_000,
      gains: [{ startSeconds: 12_001 / 60_000, endSeconds: 27_001 / 60_000, gainDb: -6 }],
    });
    const l = await audioPlan({
      offset: 18_000,
      sourceStart: 30_000,
      assetDuration: 180_000,
      kind,
    });
    expect(l[0]).toMatchObject({
      startSeconds: 0,
      sourceStartSeconds: 0.5,
      durationSeconds: 1.3,
      sourceDurationSeconds: 1.3,
    });
    expect(l[1]).toEqual(base[1]);
  },
);

it('J-cut 受源头和时间轴零点限制，L-cut 受素材末尾和成片末尾限制', async () => {
  expect((await audioPlan({ offset: -90_000 }))[1]).toMatchObject({
    startSeconds: 0.5,
    sourceStartSeconds: 0,
    durationSeconds: 1.5,
    sourceDurationSeconds: 1.5,
  });
  expect((await audioPlan({ offset: -120_000, sourceStart: 90_000 }))[1]).toMatchObject({
    startSeconds: 0,
    sourceStartSeconds: 0.5,
    durationSeconds: 2,
    sourceDurationSeconds: 2,
  });
  expect(
    (await audioPlan({ offset: 90_000, sourceStart: 30_000, assetDuration: 105_000 }))[0],
  ).toMatchObject({
    durationSeconds: 1.25,
    sourceDurationSeconds: 1.25,
  });
  expect(
    (await audioPlan({ offset: 18_000, sourceStart: 30_000, assetDuration: null }))[0],
  ).toMatchObject({
    durationSeconds: 1,
    sourceDurationSeconds: 1,
  });
  expect((await audioPlan({ offset: 120_000 }))[0]).toMatchObject({
    durationSeconds: 2,
    sourceDurationSeconds: 2,
  });
});
it('零和缺省延用原取段，间隔片段与画面轨不参与交错', async () => {
  const base = await audioPlan();
  expect(await audioPlan({ offset: 0 })).toEqual(base);
  expect(base[1]).toMatchObject({
    startSeconds: 1,
    sourceStartSeconds: 0.5,
    durationSeconds: 1,
    sourceDurationSeconds: 1,
  });
  expect(
    await audioPlan({
      offset: -12_000,
      sourceStart: 30_000,
      assetDuration: 180_000,
      kind: 'audio',
      secondStart: 90_000,
    }),
  ).toEqual(
    await audioPlan({
      offset: 0,
      sourceStart: 30_000,
      assetDuration: 180_000,
      kind: 'audio',
      secondStart: 90_000,
    }),
  );
  expect(
    await audioPlan({ offset: -12_000, sourceStart: 30_000, assetDuration: 180_000, kind: 'main' }),
  ).toEqual([]);
});

it('共享录音的旁白 J-cut 最多提前到源头，L-cut 可延长至源尾', async () => {
  const j = await audioPlan({
    offset: -45_000,
    sourceStart: 15_000,
    assetDuration: 90_000,
    kind: 'voice',
    secondStart: 60_000,
    narration: true,
  });
  expect(j[1]).toMatchObject({
    voice: true,
    startSeconds: 0.75,
    sourceStartSeconds: 0,
    durationSeconds: 1.25,
    gains: [{ startSeconds: 0.25, endSeconds: 0.5, gainDb: -6 }],
  });
  const l = await audioPlan({
    offset: 45_000,
    sourceStart: 15_000,
    assetDuration: 90_000,
    kind: 'voice',
    secondStart: 60_000,
    narration: true,
  });
  expect(l[0]).toMatchObject({
    voice: true,
    startSeconds: 0,
    durationSeconds: 1.25,
    sourceStartSeconds: 0.25,
    sourceDurationSeconds: 1.25,
  });
});

it.each(['media', 'narration'])('%s 短取段在切点前已结束，L-cut 保留原有静音尾部', async (kind) => {
  const plan = await audioPlan({
    offset: 18_000,
    sourceStart: 15_000,
    assetDuration: 180_000,
    kind: 'voice',
    secondStart: 60_000,
    narration: kind === 'narration',
    sourceDuration: 30_000,
  });
  expect(plan[0]).toMatchObject({
    durationSeconds: 1,
    sourceStartSeconds: 0.25,
    sourceDurationSeconds: 0.5,
  });
});
