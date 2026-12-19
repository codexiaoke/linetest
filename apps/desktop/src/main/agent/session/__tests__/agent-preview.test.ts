import { expect, it } from 'vitest';
import { VideoToolSchemas } from '@linetest/contracts';
import { resolveTimeline } from '@linetest/core';
import { coreDomain } from '../../../infra/ports.js';
import { clip, primitive } from '../../__tests__/director-tools-harness.js';
import { planStoryboardSamples } from '../agent-preview.js';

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

it('真实重叠按交集取中点；窗口占满末镜时不标注不存在的落稳帧', () => {
  expect(seams(68000, 180000, 24000)).toEqual([
    ['seam_before', 29, 'a'],
    ['seam_mid', 32, 'b'],
    ['seam_after', 40, 'b'],
  ]);
  expect(seams(60000, 76000, 24000)).toEqual([
    ['seam_before', 29, 'a'],
    ['seam_mid', 34, 'b'],
  ]);
  expect(seams(60000, 68000, 24000)).toEqual([
    ['seam_before', 29, 'a'],
    ['seam_mid', 32, 'b'],
  ]);
});

it('硬切仍只在两侧抽帧', () => {
  expect(seams(60000, 180000, 0)).toEqual([
    ['seam_before', 29, 'a'],
    ['seam_after', 36, 'b'],
  ]);
});
