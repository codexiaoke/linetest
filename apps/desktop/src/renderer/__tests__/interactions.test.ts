import { permissionResponse, clarificationResponse, tuneCard } from '../card-responses';
import { fixture } from './fixture';
import { describe, expect, it } from 'vitest';
import { DesktopRequestSchema, type EffectSpec } from '@linetest/contracts';
import { addClip, addEffect, CLIP_NAMES, EFFECT_NAMES, type ClipKind } from '../clip-library';
import {
  splitAt,
  attachAnchor,
  setTransform,
  command,
  frameTick,
  gestureCommand,
  tickFrame,
  TRANSITIONS,
} from '../workbench-model';
import { currentTransform, normalizedPoint, regionBetween } from '../scene-preview';
const timing = {
  clipId: 'sample',
  trackId: 'main',
  range: { startTick: 60000, endTick: 180000 },
  startFrame: 30,
  endFrame: 90,
};
describe('渲染层结构化编辑', () => {
  it.each(Object.keys(CLIP_NAMES) as ClipKind[])('%s 默认片段通过宿主契约', (kind) => {
    const cmd = addClip(kind, kind === 'narration' ? 'voice' : 'main', 0, 'sample');
    expect(DesktopRequestSchema.parse(command(cmd))).toEqual(command(cmd));
    expect(cmd.clip.takes[0]?.payload.kind).toBe(
      kind === 'narration' ? 'narration' : 'primitive_scene',
    );
  });
  it('六类特效和六类相邻转场均可进入命令入口', () => {
    const clip = addClip('code_stepper', 'main', 0, 'sample').clip;
    for (const kind of Object.keys(EFFECT_NAMES) as EffectSpec['kind'][])
      expect(DesktopRequestSchema.parse(command(addEffect(kind, clip, 'effect'))).type).toBe(
        'command',
      );
    for (const kind of Object.keys(TRANSITIONS) as (keyof typeof TRANSITIONS)[])
      expect(
        DesktopRequestSchema.parse(
          command({
            type: 'add_transition',
            transition: {
              kind,
              id: 'change',
              fromClipId: 'sample',
              toClipId: 'next',
              durationTicks: kind === 'cut' ? 0 : 30000,
            },
          }),
        ).type,
      ).toBe('command');
  });
  it('移动按切点吸附，左右修剪夹紧在原片段内', () => {
    const move = gestureCommand('move', timing, 1998, [62000], 3, 'overlay');
    expect(move).toEqual({
      type: 'move_clip',
      clipId: 'sample',
      trackId: 'overlay',
      startTick: 62000,
    });
    const left = gestureCommand('left', timing, 15000, [], 0),
      right = gestureCommand('right', timing, -200000, [], 0);
    expect(left).toMatchObject({ range: { startTick: 75000, endTick: 180000 } });
    expect(right).toMatchObject({ range: { startTick: 60000, endTick: 60001 } });
    for (const cmd of [move, left, right])
      expect(DesktopRequestSchema.parse(command(cmd))).toEqual(command(cmd));
  });
  it('切分、挂靠与竖屏变换保留目标 ID 和当前画幅', () => {
    const clip = addClip('callout_card', 'main', 0, 'sample').clip;
    clip.aspectOverrides = { '9:16': { x: 0.3 } };
    expect(currentTransform(clip, '16:9').x).toBe(0);
    const transform = currentTransform(clip, '9:16');
    expect(transform.x).toBe(0.3);
    for (const request of [
      splitAt('sample', 120000, 'after'),
      attachAnchor('sample', 'voice', 'word'),
      setTransform('sample', '9:16', transform),
    ])
      expect(DesktopRequestSchema.parse(request)).toEqual(request);
  });
  it('调参、权限应答与三类表单回答均为合法请求', () => {
    const items = fixture('base').session.messages.flatMap((m) => m.items);
    const mod = items.find((i) => i.kind === 'modification'),
      perm = items.find((i) => i.kind === 'permission'),
      form = items.find((i) => i.kind === 'clarification');
    if (!mod || !perm || !form) throw new Error('缺少测试卡');
    const answers = new FormData();
    answers.set('speed', 'normal');
    answers.set('note', '正文');
    expect(() => clarificationResponse(form, answers)).toThrow('对象');
    answers.append('targets', 'first');
    const response = clarificationResponse(form, answers);
    expect(response).toMatchObject({
      requestId: 'form',
      answers: { speed: 'normal', note: '正文', targets: ['first'] },
    });
    const requests = [
      ...mod.card.tunableParams.map((p) => tuneCard(mod.card, p.id, p.value)),
      permissionResponse(perm, 'once'),
      permissionResponse(perm, null),
      clarificationResponse(form, null),
      response,
    ];
    for (const req of requests) expect(DesktopRequestSchema.parse(req)).toEqual(req);
  });
  it('分数帧率换算与反向框选保留精确边界', () => {
    const fps = { numerator: 24000, denominator: 1001 };
    for (const frame of [0, 1, 23, 24000, 2500000])
      expect(tickFrame(frameTick(frame, fps), fps)).toBe(frame);
    expect(frameTick(24000, fps)).toBe(60060000);
    const point = normalizedPoint(80, 200, { left: 10, top: 20, width: 100, height: 100 });
    expect(regionBetween(point, { x: 0.2, y: 0 })).toMatchObject({ x: 0.2, y: 0, height: 1 });
    expect(regionBetween(point, point)).toBeUndefined();
  });
});
