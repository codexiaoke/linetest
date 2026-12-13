import { expect, it } from 'vitest';
import {
  COLOR_GRADE_PRESETS,
  DesktopRequestSchema,
  ProposedCommandSchema,
  type WorkCommand,
} from '@linetest/contracts';
import {
  buildElementClip,
  buildAddEffectCommand,
  ELEMENT_CLIP_NAMES,
  command,
  TRANSITIONS,
  type ElementClipKind,
  type EffectPresetKind,
} from '../../../shared/model';

function expectProposal(cmd: WorkCommand) {
  expect(ProposedCommandSchema.parse(cmd)).toEqual(cmd);
  expect(DesktopRequestSchema.safeParse(command(cmd)).success).toBe(false);
}

it.each(Object.keys(ELEMENT_CLIP_NAMES) as ElementClipKind[])(
  '%s 默认片段可以提卡，不能直发',
  (kind) => {
    const cmd = {
      type: 'add_clip' as const,
      trackId: kind === 'narration' ? 'voice' : 'main',
      clip: buildElementClip(kind, 0, 'sample'),
    };
    expectProposal(cmd);
    const payload = cmd.clip.takes[0]?.payload;
    if (kind === 'narration') expect(payload?.kind).toBe('narration');
    else expect(payload).toMatchObject({ kind: 'primitive_scene', objects: [{ kind }] });
  },
);
it('特效和相邻转场可以提卡，不能直发', () => {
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
  for (const kind of kinds) expectProposal(buildAddEffectCommand(kind, clip, 'effect'));
  for (const kind of Object.keys(TRANSITIONS) as (keyof typeof TRANSITIONS)[])
    expectProposal({
      type: 'add_transition',
      transition: {
        kind,
        id: 'change',
        fromClipId: 'sample',
        toClipId: 'next',
        durationTicks: kind === 'cut' ? 0 : 30000,
      },
    });
});
