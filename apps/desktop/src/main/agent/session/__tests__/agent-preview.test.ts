import { expect, it } from 'vitest';
import { VideoToolSchemas } from '@linetest/contracts';
import { resolveTimeline } from '@linetest/core';
import { coreDomain } from '../../../infra/ports.js';
import { clip, primitive } from '../../__tests__/director-tools-harness.js';
import { analyzeReviewDiagnostics, planStoryboardSamples } from '../agent-preview.js';

function seams(firstEnd: number, secondEnd: number, durationTicks: number) {
  const work = coreDomain.create('接缝抽帧', '16:9');
  work.fps = { numerator: 30, denominator: 1 };
  work.tracks[0]?.clips.push(
    clip('a', primitive, 0, firstEnd),
    clip('b', primitive, 60000, secondEnd),
  );
  work.transitions.push({ id: 't', kind: 'fade', fromClipId: 'a', toClipId: 'b', durationTicks });
  const input = VideoToolSchemas.preview_canvas.input.parse({ sampleCount: 8, strategy: 'review' });
  return planStoryboardSamples(work, resolveTimeline(work), input)
    .samples.filter((s) => s.sampleRole?.startsWith('seam_'))
    .map((s) => [s.sampleRole, s.frameIndex, s.clipId]);
}

it('顺接抽取切前末帧、切后转场中点和转场结束后 0.2 秒，不把中点当成落稳帧', () => {
  expect(seams(60000, 180000, 24000)).toEqual([
    ['seam_before', 29, 'a'],
    ['seam_mid', 36, 'b'],
    ['seam_after', 48, 'b'],
  ]);
});

it('真实重叠按交集取中点，短后镜按预留末帧后的窗口取中点', () => {
  expect(seams(68000, 180000, 24000)).toEqual([
    ['seam_before', 29, 'a'],
    ['seam_mid', 32, 'b'],
    ['seam_after', 40, 'b'],
  ]);
  expect(seams(60000, 76000, 24000)).toEqual([
    ['seam_before', 29, 'a'],
    ['seam_mid', 33, 'b'],
  ]);
  expect(seams(60000, 68000, 24000)).toEqual([
    ['seam_before', 29, 'a'],
    ['seam_mid', 31, 'b'],
  ]);
});

it('硬切仍只在两侧抽帧', () => {
  expect(seams(60000, 180000, 0)).toEqual([
    ['seam_before', 29, 'a'],
    ['seam_after', 36, 'b'],
  ]);
});

it('8 帧末镜保留第 37 帧落稳，诊断只统计 7 帧的实际窗口', () => {
  const work = coreDomain.create('短镜审片', '16:9');
  work.tracks[0]?.clips.push(clip('a', primitive, 0, 60000), clip('b', primitive, 60000, 76000));
  work.transitions.push({
    id: 't',
    kind: 'push',
    fromClipId: 'a',
    toClipId: 'b',
    durationTicks: 24000,
  });
  const timeline = resolveTimeline(work);
  const input = VideoToolSchemas.preview_canvas.input.parse({ sampleCount: 8, strategy: 'review' });
  const { samples } = planStoryboardSamples(work, timeline, input);
  expect
    .soft(
      samples
        .filter((s) => s.sampleRole === 'settled' && s.clipId === 'b')
        .map((s) => s.frameIndex),
    )
    .toEqual([37]);
  expect
    .soft(analyzeReviewDiagnostics(work, timeline, samples, []).transitionOverlapSec)
    .toBe(0.23);
});

it('主轨连续三秒，叠加轨的顺接中点也要在八帧审片内覆盖', () => {
  const work = coreDomain.create('叠加转场', '16:9');
  work.tracks[0]?.clips.push(clip('base', primitive, 0, 180000));
  work.tracks
    .find((t) => t.kind === 'overlay')
    ?.clips.push(clip('a', primitive, 0, 60000), clip('b', primitive, 60000, 120000));
  work.transitions.push({
    id: 't',
    kind: 'fade',
    fromClipId: 'a',
    toClipId: 'b',
    durationTicks: 24000,
  });
  const input = VideoToolSchemas.preview_canvas.input.parse({ sampleCount: 8, strategy: 'review' });
  const { samples } = planStoryboardSamples(work, resolveTimeline(work), input);
  expect(samples.length).toBeLessThanOrEqual(8);
  expect(samples).toContainEqual(
    expect.objectContaining({ sampleRole: 'seam_mid', frameIndex: 36, clipId: 'b' }),
  );
});

it('转场多于预算时仍按全片分布抽取落稳帧', () => {
  const work = coreDomain.create('全片落稳', '16:9');
  for (let index = 0; index < 10; index++) {
    work.tracks[0]?.clips.push(clip(String(index), primitive, index * 60000, (index + 1) * 60000));
    if (index > 0)
      work.transitions.push({
        id: 't' + index,
        kind: 'fade',
        fromClipId: String(index - 1),
        toClipId: String(index),
        durationTicks: 24000,
      });
  }
  const input = VideoToolSchemas.preview_canvas.input.parse({ sampleCount: 8, strategy: 'review' });
  const { samples } = planStoryboardSamples(work, resolveTimeline(work), input);
  expect(samples.at(-1)).toMatchObject({ clipId: '9', sampleRole: 'settled' });
});
