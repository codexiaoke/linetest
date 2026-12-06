import { expect, it } from 'vitest';
import { DesktopRequestSchema, type EffectSpec } from '@linetest/contracts';
import { addClip, addEffect, CLIP_NAMES, EFFECT_NAMES, type ClipKind } from '../clip-factory';
import { command, TRANSITIONS } from '../../../shared/model/workbench-view';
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
