import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ClipSchema,
  ExportPreflightSchema,
  VideoToolSchemas,
  type AssetUnderstanding,
  type ShotComposition,
  type Transform,
} from '@linetest/contracts';
import { expect, it, vi } from 'vitest';
import { planPortraitReflow } from '@linetest/core';
import * as placement from '../analysis/overlay-placement.js';
import {
  mergePortraitWarnings,
  samplePortraitLayoutWarnings,
} from '../analysis/portrait-layout-audit.js';
import { sha256 } from '../../../infra/media/scene-files.js';
import type { WorkbenchHostController } from '../../../workbench/workbench-controller.js';
import {
  acceptCardRequest,
  reviewVersion,
  applyFixture,
  callDirector,
  currentWork,
  withTemplateWork,
} from '../../../__tests__/fixtures/media-fixtures.js';

const right = { x: 0.71, y: 0.074, width: 0.1, height: 0.04, confidence: 0.9 };
function composition(box = right): ShotComposition {
  return {
    faceCount: 1,
    faces: [box],
    subjects: [{ ...box, category: 'person' }],
    text: [box],
    emptyArea: null,
  };
}
const assetId = 'video';
const range = { startTick: 0, endTick: 60000 };
const keyword = {
  templateId: 'overlay_keyword_pop',
  summary: '加关键词',
  title: '重点',
  atSec: 0,
  durationSec: 1,
  track: 'overlay',
  props: { keyword: '慢一点' },
};
const transform: Transform = {
  x: 0,
  y: 0,
  width: 1,
  height: 1,
  rotationDegrees: 0,
  opacity: 1,
  fit: 'cover',
  blendMode: 'normal',
};

async function register(
  host: WorkbenchHostController,
  directory: string,
  shots: AssetUnderstanding['shots'],
) {
  const file = 'assets/take.mp4';
  writeFileSync(join(directory, file), 'synthetic');
  const hash = sha256('synthetic');
  applyFixture(host, {
    type: 'register_asset',
    asset: {
      id: assetId,
      kind: 'video',
      sha256: hash,
      durationTicks: 600000,
      licenseStatus: 'owned',
      location: { kind: 'archived', path: file },
    },
  });
  const analysis = host['current']?.analysis;
  assert(analysis);
  vi.spyOn(analysis, 'understanding').mockImplementation((id) =>
    id === assetId
      ? {
          sha256: hash,
          kind: 'video',
          analyzerRevision: 1,
          analyzedAt: '2026-01-01T00:00:00Z',
          shots,
          keyframes: [],
          durationTicks: 600000,
          audio: { hasAudio: false },
          transcript: { status: 'no_audio' },
        }
      : undefined,
  );
  return analysis;
}
function shot(box = right) {
  return { index: 0, score: 0, startTick: 0, endTick: 600000, composition: composition(box) };
}
function video(host: WorkbenchHostController, media = {}, extra = {}) {
  return applyFixture(host, {
    type: 'add_clip',
    trackId: 'main',
    clip: ClipSchema.parse({
      id: 'take',
      title: '口播',
      range,
      activeTakeId: 'a',
      takes: [{ id: 'a', label: '原片', payload: { kind: 'media', assetId, ...media } }],
      ...extra,
    }),
  });
}
async function propose(host: WorkbenchHostController, input: object = keyword) {
  // 工具只回传制卡结果，直接观察实际选位过程的模式与逐帧告警。
  const select = vi.spyOn(placement, 'placeOverlays');
  try {
    const result = VideoToolSchemas.write_scene.output.parse(
      await callDirector(host, 'write_scene', input),
    );
    const placements = await select.mock.results[0]?.value;
    return { ...result, placements };
  } finally {
    select.mockRestore();
  }
}

it('没有构图数据保留模板默认值并说明，不给没有位置的模板加字段', async () => {
  await withTemplateWork(async (host) => {
    const { card, placements } = await propose(host);
    expect(placements).toMatchObject([
      {
        placement: 'top_right',
        mode: 'default',
        warnings: [expect.stringContaining('没有可用的构图数据')],
      },
    ]);
    expect(card.summary).toBe('加关键词');
    expect(
      (await propose(host, { ...keyword, templateId: 'overlay_camera_rec', props: {} })).placements,
    ).toBeUndefined();
  });
});

it('显式位置保持不变，按片段标题、绝对帧号和类别提示，预检不阻断，原位替换自动避让', async () => {
  await withTemplateWork(async (host, directory) => {
    await register(host, directory, [shot()]);
    await video(host);
    const { card, placements } = await propose(host, {
      ...keyword,
      props: { ...keyword.props, placement: 'top_right' },
    });
    const messages = [
      '「重点」挡住了画面里的人脸（F7）',
      '「重点」挡住了画面主体（F7）',
      '「重点」压住了画面里原有的文字（F7）',
    ];
    expect(placements).toMatchObject([
      { placement: 'top_right', mode: 'explicit', warnings: messages },
    ]);
    expect(card.summary).toBe(keyword.summary);
    expect(currentWork(host).tracks[1]?.clips).toHaveLength(0);
    await host.dispatch(acceptCardRequest(host, card.cardId));
    const preflight = await host.preflightExport();
    expect(preflight.ok).toBe(true);
    expect(preflight.issues.map((i) => i.message)).toEqual(messages);
    expect(
      ExportPreflightSchema.parse(await callDirector(host, 'export_work', { kind: 'preflight' })),
    ).toEqual(preflight);
    const clipId = placements?.[0]?.clipId;
    const replacement = await propose(host, {
      templateId: keyword.templateId,
      summary: keyword.summary,
      clipId,
      props: keyword.props,
    });
    expect(replacement.placements).toEqual([
      { clipId, placement: 'top_left', mode: 'auto', warnings: [] },
    ]);
    expect(replacement.card.summary).toBe('加关键词（已避开人物）');
    await host.dispatch(acceptCardRequest(host, replacement.card.cardId));
    expect((await host.preflightExport()).issues).toEqual([]);
  });
});

it('前半段画面为空，后半段切入右上角人脸时仍会避让，素材指纹不符时回退', async () => {
  await withTemplateWork(async (host, directory) => {
    const analysis = await register(host, directory, [
      {
        ...shot(),
        endTick: 30000,
        composition: { faceCount: 0, faces: [], subjects: [], text: [], emptyArea: null },
      },
      { ...shot(), startTick: 30000, index: 1 },
    ]);
    await video(host);
    const first = await propose(host, { ...keyword, durationSec: 0.5 });
    expect(first.placements).toMatchObject([
      { mode: 'auto', placement: 'top_right', warnings: [] },
    ]);
    const full = await propose(host);
    expect(full.placements).toMatchObject([{ mode: 'auto', placement: 'top_left', warnings: [] }]);
    const analyzed = analysis.understanding(assetId);
    assert(analyzed);
    vi.mocked(analysis.understanding).mockReturnValue({ ...analyzed, sha256: sha256('expired') });
    expect((await propose(host)).placements).toMatchObject([
      { mode: 'default', placement: 'top_right' },
    ]);
  });
});

it('取段起点和倍速共同选中后镜头，裁切后右侧的人脸按 cover 实际画幅命中', async () => {
  await withTemplateWork(async (host, directory) => {
    await register(host, directory, [
      { ...shot({ ...right, x: 0.12 }), endTick: 90000 },
      {
        ...shot({ ...right, x: 0.855, y: 0.29, width: 0.05, height: 0.02 }),
        startTick: 90000,
        index: 1,
      },
    ]);
    await video(
      host,
      {
        sourceRange: { startTick: 64000, endTick: 184000 },
        playback: { mode: 'play', speed: 2, reverse: false, loop: false },
      },
      { transform: { ...transform, crop: { x: 0.5, y: 0, width: 0.5, height: 1 } } },
    );
    const auto = await propose(host, { ...keyword, durationSec: 0.5 });
    expect(auto.placements).toMatchObject([{ placement: 'top_left', mode: 'auto' }]);
    const fixed = await propose(host, {
      ...keyword,
      durationSec: 0.5,
      props: { ...keyword.props, placement: 'top_right' },
    });
    expect(fixed.placements?.[0]?.warnings).toHaveLength(3);
  });
});

it('9:16 使用竖版旋转覆盖，帧级审计保留三类提醒，完全不透明舞台遮住原片时免报', async () => {
  await withTemplateWork(async (host, directory) => {
    applyFixture(host, { type: 'set_aspect_ratio', aspectRatio: '9:16' });
    const analysis = await register(host, directory, [
      shot({ ...right, x: 0.2, y: 0.906, width: 0.08, height: 0.022 }),
    ]);
    await video(host, {}, { aspectOverrides: { '9:16': { rotationDegrees: 180 } } });
    const auto = await propose(host);
    expect(auto.placements).toMatchObject([{ placement: 'top_left', mode: 'auto' }]);
    const { card } = await propose(host, {
      ...keyword,
      props: { ...keyword.props, placement: 'top_right' },
    });
    await host.dispatch(acceptCardRequest(host, card.cardId));
    const audit = () => samplePortraitLayoutWarnings(currentWork(host), directory, { analysis });
    expect((await audit()).map((w) => w.compositionKind).filter(Boolean)).toEqual([
      'face_occluded',
      'subject_occluded',
      'text_occluded',
    ]);
    const onlyVideo = await samplePortraitLayoutWarnings(currentWork(host), directory, {
      clipIds: ['take'],
      analysis,
    });
    expect(onlyVideo.filter((w) => w.compositionKind)).toHaveLength(3);
    const { commands, warnings } = planPortraitReflow(currentWork(host));
    const { card: reflow } = VideoToolSchemas.edit_timeline.output.options[0].parse(
      await callDirector(host, 'edit_timeline', { summary: '竖屏重排', commands }),
    );
    const projected = host['current']?.editor.previewCard(reflow.cardId).work;
    assert(projected);
    const sampled = await samplePortraitLayoutWarnings(projected, directory, { analysis });
    const merged = mergePortraitWarnings(warnings, sampled);
    expect(merged.filter((w) => w.compositionKind)).toHaveLength(3);
    expect(mergePortraitWarnings(merged, sampled)).toEqual(merged);
    await host.dispatch({ type: 'review_card', action: 'reject', cardId: reflow.cardId });
    applyFixture(host, {
      type: 'add_track',
      track: { id: 'stage', kind: 'overlay', title: '舞台' },
    });
    const stage = await propose(host, {
      ...keyword,
      track: 'stage',
      templateId: 'canvas_blueprint_orbit',
      props: {},
    });
    await host.dispatch(acceptCardRequest(host, stage.card.cardId));
    expect((await audit()).filter((w) => w.compositionKind)).toEqual([]);
  });
});

it('Vlog 按同批新镜头选片名与邮戳位置，并对显式位置返回告警', async () => {
  await withTemplateWork(async (host, directory) => {
    const center = { ...right, x: 0.45, y: 0.45, width: 0.1, height: 0.1 };
    const left = { ...right, x: 0.08, y: 0.16 };
    await register(host, directory, [
      { ...shot(center), endTick: 300000 },
      { ...shot(left), index: 1, startTick: 300000 },
    ]);
    const plan = '旅行剪辑';
    const { card: footage } = VideoToolSchemas.edit_timeline.output.options[0].parse(
      await callDirector(host, 'edit_timeline', {
        plan,
        ops: [0, 5].map((inSec) => ({
          op: 'place_media',
          assetId,
          inSec,
          outSec: inSec + 5,
          keepAudio: false,
        })),
      }),
    );
    const title = {
      plan,
      summary: plan,
      track: 'overlay',
      atSec: 0,
      durationSec: 3,
      templateId: 'overlay_vlog_title',
    };
    const fixed = await propose(host, {
      ...title,
      props: { title: '沿海散步', placement: 'center' },
    });
    expect(fixed.placements?.[0]).toMatchObject({
      mode: 'explicit',
      placement: 'center',
      warnings: expect.arrayContaining([expect.stringContaining('人脸')]),
    });
    const opening = await propose(host, {
      ...title,
      props: { title: '沿海散步' },
      supersedesCardId: fixed.card.cardId,
    });
    const stamp = await propose(host, {
      plan,
      summary: plan,
      track: 'overlay',
      atSec: 5,
      durationSec: 3,
      templateId: 'overlay_location_stamp',
      props: { location: '北岸' },
    });
    expect(opening.placements).toMatchObject([{ mode: 'auto', placement: 'bottom_left' }]);
    expect(stamp.placements).toMatchObject([{ mode: 'auto', placement: 'top_right' }]);
    expect(opening.card.summary).toBe('旅行剪辑（已避开人物）');
    expect(currentWork(host).tracks.flatMap((t) => t.clips)).toEqual([]);
    await host.dispatch({
      type: 'review_plan',
      action: 'accept',
      planId: footage.plan?.id,
      cardIds: [footage.cardId, opening.card.cardId, stamp.card.cardId],
      reviewVersion: reviewVersion(host, footage.cardId),
    });
    expect((await host.preflightExport()).issues).toEqual([]);
  });
});

it.each([
  [true, false],
  [true, true],
  [false, false],
])('新闻角标按位置重算布局且不误报已避让（绑定 %s，双侧遮挡 %s）', async (bound, both) => {
  await withTemplateWork(async (host, directory) => {
    const left = { ...right, x: 0.085, y: 0.08 };
    const faces = both ? [left, { ...left, x: 0.82 }] : [left];
    await register(host, directory, [
      {
        ...shot(),
        composition: { faces, faceCount: faces.length, subjects: [], text: [], emptyArea: null },
      },
    ]);
    await video(host);
    applyFixture(host, {
      type: 'set_variable',
      variable: { id: 'headline', label: '栏目', value: '城市观察' },
    });
    const { card, placements } = await propose(host, {
      ...keyword,
      templateId: 'overlay_news_bug',
      props: { title: bound ? { $var: 'headline' } : '城市观察' },
    });
    const warnings = both ? ['「重点」挡住了画面里的人脸（F7）'] : [];
    expect(placements).toMatchObject([
      { mode: 'auto', placement: both ? 'top_left' : 'top_right', warnings },
    ]);
    expect(card.summary).toBe(both ? keyword.summary : keyword.summary + '（已避开人物）');
    await host.dispatch(acceptCardRequest(host, card.cardId));
    expect((await host.preflightExport()).issues.map((i) => i.message)).toEqual(
      both ? [expect.stringContaining('挡住了画面里的人脸')] : [],
    );
  });
});
