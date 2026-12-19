import {
  TICKS_PER_SECOND,
  TickSchema,
  transitionWindow,
  type Clip,
  type ColorGradePresetId,
  type TickRange,
  type Track,
  type TransitionDirection,
  type TransitionEasing,
  type TransitionSpec,
  type WorkCommand,
} from '@linetest/contracts';
import { secToTicks } from './sec-placement.js';
import { resolveClipRanges, type ProjectedWork } from './timeline-resolver.js';
import { locateClip } from './work-lookup.js';

/** 以后镜为入口，声音提前量为正时对应后镜提前进入的 J-cut。 */
export interface InlineTransitionInput {
  toClipId: string;
  fromClipId?: string;
  kind: TransitionSpec['kind'];
  durationSec?: number;
  direction?: TransitionDirection;
  easing?: TransitionEasing;
  audioLeadSec?: number;
  soundAssetId?: string;
  idFactory: () => string;
}

type VisibleClip = { clip: Clip; range: TickRange };

function orderedClips(track: Track, ranges: ReadonlyMap<string, TickRange>): VisibleClip[] {
  return track.clips
    .map((clip) => ({ clip, range: ranges.get(clip.id) ?? clip.range }))
    .sort((a, b) => a.range.startTick - b.range.startTick);
}

function durationTicksOf(range: TickRange): number {
  return range.endTick - range.startTick;
}

function transitionDuration(from: VisibleClip, to: VisibleClip, seconds = 0.4): number {
  return Math.min(secToTicks(seconds), durationTicksOf(from.range), durationTicksOf(to.range));
}

function transitionOptions(input: InlineTransitionInput) {
  const options: Pick<
    TransitionSpec,
    'direction' | 'easing' | 'soundAssetId' | 'audioOffsetTicks'
  > = {};
  if (input.direction !== undefined) options.direction = input.direction;
  if (input.easing !== undefined) options.easing = input.easing;
  if (input.soundAssetId !== undefined) options.soundAssetId = input.soundAssetId;
  if (input.audioLeadSec !== undefined) {
    // 预览按负偏移提前后镜原声，正偏移延长前镜原声。先对有符号秒数舍入再反向。
    const ticks = TickSchema.parse(Math.round(input.audioLeadSec * TICKS_PER_SECOND));
    options.audioOffsetTicks = ticks === 0 ? 0 : -ticks;
  }
  return options;
}

/** 不挪动镜头，内联音效重音对准实际转场中点。自动配对容忍 50 毫秒间隙，无画面交叠时的间隙仍按切点贴音。 */
export function planInlineTransition(
  work: ProjectedWork,
  input: InlineTransitionInput,
): { commands: WorkCommand[]; transitionStartTick?: number; sfxPeakTick?: number } {
  const { track, clip } = locateClip(work, input.toClipId);
  const { ranges } = resolveClipRanges(work);
  const to = { clip, range: ranges.get(clip.id) ?? clip.range };
  const clips = orderedClips(track, ranges);
  const cutTick = to.range.startTick;
  const from =
    input.fromClipId === undefined
      ? clips.findLast(({ range }) => range.startTick < cutTick)
      : clips.find(({ clip }) => clip.id === input.fromClipId);
  if (!from) return { commands: [] };
  if (input.fromClipId === undefined && cutTick - from.range.endTick > secToTicks(0.05)) {
    return { commands: [] };
  }

  const existing = work.transitions.find(
    (t) => t.fromClipId === from.clip.id && t.toClipId === to.clip.id,
  );
  if (input.kind === 'cut') {
    return { commands: existing ? [{ type: 'remove_transition', transitionId: existing.id }] : [] };
  }
  if (from.range.startTick >= cutTick) return { commands: [] };

  const durationTicks = transitionDuration(from, to, input.durationSec);
  const transition: TransitionSpec = {
    ...existing,
    id: existing?.id ?? input.idFactory(),
    fromClipId: from.clip.id,
    toClipId: to.clip.id,
    kind: input.kind,
    durationTicks,
    ...transitionOptions(input),
  };
  // 顺接从切点起定格前镜，重叠只占实际交集。重音跟随画面中点，原声交错仍相对切点。
  const window = transitionWindow(
    transition,
    { trackId: track.id, range: from.range },
    { trackId: track.id, range: to.range },
    work.fps,
  );
  const windowTicks = window ? window.endTick - window.startTick : 0;
  return {
    commands: [{ type: existing ? 'update_transition' : 'add_transition', transition }],
    transitionStartTick: cutTick,
    sfxPeakTick: cutTick + Math.round(windowTicks / 2),
  };
}

interface BulkStyleInput {
  defaultTransition?: Exclude<TransitionSpec['kind'], 'cut'>;
  transitionDurationSec?: number;
  colorGrade?: ColorGradePresetId;
  gradeIntensity?: number;
  idFactory: () => string;
}

function appendDefaultTransitions(
  clips: VisibleClip[],
  work: ProjectedWork,
  input: BulkStyleInput,
  commands: WorkCommand[],
): void {
  if (!input.defaultTransition) return;
  // 在完整顺序上逐对检查锁，不能预先移除锁定片段再把它两侧的镜头配成一对。
  for (const [index, to] of clips.entries()) {
    const from = clips[index - 1];
    if (!from || from.clip.locks.locked || to.clip.locks.locked) continue;
    if (from.range.startTick >= to.range.startTick || from.range.endTick < to.range.startTick)
      continue;
    const fromClipId = from.clip.id;
    const toClipId = to.clip.id;
    if (work.transitions.some((t) => t.fromClipId === fromClipId && t.toClipId === toClipId))
      continue;
    commands.push({
      type: 'add_transition',
      transition: {
        id: input.idFactory(),
        kind: input.defaultTransition,
        fromClipId,
        toClipId,
        durationTicks: transitionDuration(from, to, input.transitionDurationSec),
      },
    });
  }
}

/** 批量风格只补主画轨缺失的转场，调色在主画和叠加轨复用旧 ID，保留已有的局部微调。 */
export function planBulkStylePolish(work: ProjectedWork, input: BulkStyleInput): WorkCommand[] {
  const commands: WorkCommand[] = [];
  const ranges = input.defaultTransition ? resolveClipRanges(work).ranges : undefined;
  for (const track of work.tracks) {
    if (track.kind !== 'main' && track.kind !== 'overlay') continue;
    if (track.kind === 'main' && ranges) {
      appendDefaultTransitions(orderedClips(track, ranges), work, input, commands);
    }
    if (input.colorGrade) appendGrades(track, input.colorGrade, input, commands);
  }
  return commands;
}

function appendGrades(
  track: Track,
  preset: ColorGradePresetId,
  input: BulkStyleInput,
  commands: WorkCommand[],
): void {
  for (const clip of track.clips) {
    if (clip.locks.locked) continue;
    const grade = clip.effects.find((effect) => effect.kind === 'color_grade');
    // 单独锁定的特效及其目标也会被执行器保护，避免一项冲突阻断全片其余调色。
    if (
      grade &&
      clip.locks.elementIds.some((id) => id === grade.id || id === grade.targetElementId)
    )
      continue;
    commands.push({
      type: grade ? 'update_effect' : 'add_effect',
      clipId: clip.id,
      effect: {
        ...grade,
        id: grade?.id ?? input.idFactory(),
        kind: 'color_grade',
        range: grade?.range ?? { startTick: 0, endTick: durationTicksOf(clip.range) },
        preset,
        intensity: input.gradeIntensity ?? grade?.intensity ?? 1,
      },
    });
  }
}
