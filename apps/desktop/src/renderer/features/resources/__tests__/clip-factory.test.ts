import { expect, it } from 'vitest';
import { DesktopRequestSchema } from '@linetest/contracts';
import { addClip, addEffect, CLIP_NAMES, EFFECT_NAMES, type ClipKind } from '../clip-factory';
import { command, TRANSITIONS, type EffectPresetKind } from '../../../shared/model';
it.each(Object.keys(CLIP_NAMES) as ClipKind[])('%s 默认片段通过宿主契约', (kind) => {
  const cmd = addClip(kind, kind === 'narration' ? 'voice' : 'main', 0, 'sample');
  expect(DesktopRequestSchema.parse(command(cmd))).toEqual(command(cmd));
  const payload = cmd.clip.takes[0]?.payload;
  if (kind === 'narration') expect(payload?.kind).toBe('narration');
  else expect(payload).toMatchObject({ kind: 'primitive_scene', objects: [{ kind }] });
});
it('资源卡特效和九类相邻转场均可进入命令入口', () => {
  const clip = addClip('code_stepper', 'main', 0, 'sample').clip;
  for (const kind of Object.keys(EFFECT_NAMES) as EffectPresetKind[])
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
