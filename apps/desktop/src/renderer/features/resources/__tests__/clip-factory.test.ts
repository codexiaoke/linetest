import { expect, it } from 'vitest';
import { COLOR_GRADE_PRESETS, DesktopRequestSchema } from '@linetest/contracts';
import {
  buildElementClip,
  buildAddEffectCommand,
  ELEMENT_CLIP_NAMES,
  command,
  TRANSITIONS,
  type ElementClipKind,
  type EffectPresetKind,
} from '../../../shared/model';
it.each(Object.keys(ELEMENT_CLIP_NAMES) as ElementClipKind[])('%s 默认片段通过宿主契约', (kind) => {
  const cmd = {
    type: 'add_clip' as const,
    trackId: kind === 'narration' ? 'voice' : 'main',
    clip: buildElementClip(kind, 0, 'sample'),
  };
  expect(DesktopRequestSchema.parse(command(cmd))).toEqual(command(cmd));
  const payload = cmd.clip.takes[0]?.payload;
  if (kind === 'narration') expect(payload?.kind).toBe('narration');
  else expect(payload).toMatchObject({ kind: 'primitive_scene', objects: [{ kind }] });
});
it('特效和相邻转场均可进入命令入口', () => {
  const clip = buildElementClip('code_stepper', 0, 'sample');
  const kinds: EffectPresetKind[] = [
    ...COLOR_GRADE_PRESETS.map(({ id }) => `grade_${id}` as const),
    'zoom',
    'focus',
    'cursor',
    'annotation',
    'highlighter',
    'brace',
    'stamp',
    'privacy',
    'gain',
  ];
  for (const kind of kinds)
    expect(
      DesktopRequestSchema.parse(command(buildAddEffectCommand(kind, clip, 'effect'))).type,
    ).toBe('command');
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
