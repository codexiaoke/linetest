import {
  clipVariableReferences,
  ProjectedWorkSchema,
  type ApplyStyleKitCommand,
  type Clip,
  type Track,
  type TransitionSpec,
  type WorkCommand,
} from '@linetest/contracts';
import { moveClip, removeClip, splitClip } from '../timeline/clip-placement.js';
import { cropClipWindow, visibleRange } from '../timeline/clip-window.js';
import { assertCutBounds } from '../timeline/cuts.js';
import { resolveTimeline, type ProjectedWork } from '../timeline/timeline-resolver.js';
import { locateClip, replaceItem, requireItem } from '../timeline/work-lookup.js';

type ClipEdit = Extract<WorkCommand, { clipId: string }>;
type WorkLevelCommand = Exclude<WorkCommand, ClipEdit>;

function applyEditTake(clip: Clip, cmd: Extract<ClipEdit, { type: 'edit_take' }>): void {
  const take = requireItem(clip.takes, cmd.takeId);
  if (take.payload.kind !== 'narration') throw new Error('改词需要旁白候选');
  const primaryUnchanged =
    cmd.text === take.payload.text ||
    (cmd.secondaryText !== undefined && cmd.text === take.payload.text.trim());
  // 副文是字幕层编辑，原录音、词锚和历史正文格式原样保留。
  if (cmd.secondaryText === '') delete take.payload.secondaryText;
  else if (cmd.secondaryText !== undefined) take.payload.secondaryText = cmd.secondaryText;
  if (primaryUnchanged && (!cmd.clearAudio || !take.payload.assetId)) return;
  // 保留按原顺序仍能在新稿中匹配的词 ID，重配时可继续挂靠；改词或显式转纯字幕时清除旧录音。
  let cursor = 0;
  const words = take.payload.words.filter((word) => {
    const index = cmd.text.indexOf(word.text, cursor);
    if (index < 0) return false;
    cursor = index + word.text.length;
    return true;
  });
  take.payload = { ...take.payload, text: cmd.text, words };
  delete take.payload.assetId;
  delete take.payload.sourceRange;
}

function applySetMediaPlayback(
  clip: Clip,
  cmd: Extract<ClipEdit, { type: 'set_media_playback' }>,
): void {
  const { payload } = requireItem(clip.takes, cmd.takeId);
  if (payload.kind !== 'media') throw new Error('播放设置需要媒体候选');
  if (cmd.playback === undefined) delete payload.playback;
  else payload.playback = cmd.playback;
  // 定格和循环直接使用源帧或源区间，只有线性播放可保留裁切前的播放原点。
  if (payload.playback?.mode === 'freeze' || payload.playback?.loop)
    delete payload.implicitPlaybackOrigin;
  if (payload.playback?.mode !== 'play' || !payload.playback.loop) {
    delete payload.loopOffsetTicks;
    delete payload.loopOffsetCarryTicks;
  }
}

function applyRemoveTake(clip: Clip, takeId: string): void {
  const take = requireItem(clip.takes, takeId);
  clip.takes.splice(clip.takes.indexOf(take), 1);
  const [remaining] = clip.takes;
  if (!remaining) throw new Error('片段必须保留至少一个候选');
  if (clip.activeTakeId === take.id) clip.activeTakeId = remaining.id;
}

function applyClipLock(clip: Clip, locked: boolean, elementId: string | undefined): void {
  if (elementId === undefined) {
    clip.locks.locked = locked;
    return;
  }
  if (locked) {
    if (!clip.locks.elementIds.includes(elementId)) clip.locks.elementIds.push(elementId);
    return;
  }
  clip.locks.elementIds = clip.locks.elementIds.filter((id) => id !== elementId);
}

type ClipEditHandlers = {
  [K in ClipEdit['type']]: (
    work: ProjectedWork,
    clip: Clip,
    track: Track,
    cmd: Extract<ClipEdit, { type: K }>,
  ) => void;
};

const CLIP_EDIT_HANDLERS: ClipEditHandlers = {
  remove_clip: (work, clip, track, cmd) => removeClip(work, clip, track, cmd.closeGap),
  move_clip: (work, clip, track, cmd) =>
    moveClip(work, {
      clip,
      from: track,
      to: requireItem(work.tracks, cmd.trackId),
      startTick: cmd.startTick,
    }),
  trim_clip: (work, clip, _track, cmd) =>
    cropClipWindow(work, clip, visibleRange(work, clip), cmd.range),
  split_clip: (work, clip, track, cmd) =>
    splitClip(work, { clip, track, atTick: cmd.atTick, id: cmd.newClipId }),
  add_take: (_work, clip, _track, cmd) => {
    clip.takes.push(cmd.take);
  },
  edit_take: (_work, clip, _track, cmd) => applyEditTake(clip, cmd),
  set_media_playback: (_work, clip, _track, cmd) => applySetMediaPlayback(clip, cmd),
  switch_take: (_work, clip, _track, cmd) => {
    clip.activeTakeId = requireItem(clip.takes, cmd.takeId).id;
  },
  remove_take: (_work, clip, _track, cmd) => applyRemoveTake(clip, cmd.takeId),
  set_anchor: (_work, clip, _track, cmd) => {
    if (cmd.anchor) clip.anchor = cmd.anchor;
    else delete clip.anchor;
  },
  set_transform: (_work, clip, _track, cmd) => {
    if (cmd.aspectRatio === '9:16') clip.aspectOverrides['9:16'] = cmd.transform;
    else clip.transform = cmd.transform;
  },
  add_effect: (_work, clip, _track, cmd) => {
    clip.effects.push(cmd.effect);
  },
  update_effect: (_work, clip, _track, cmd) => replaceItem(clip.effects, cmd.effect),
  remove_effect: (_work, clip, _track, cmd) => {
    clip.effects.splice(clip.effects.indexOf(requireItem(clip.effects, cmd.effectId)), 1);
  },
  update_primitive: (_work, clip, _track, cmd) => {
    const { payload } = requireItem(clip.takes, cmd.takeId);
    if (payload.kind !== 'primitive_scene') throw new Error('目标候选不包含原语');
    replaceItem(payload.objects, cmd.object);
  },
  lock_clip: (_work, clip, _track, cmd) => applyClipLock(clip, true, cmd.elementId),
  unlock_clip: (_work, clip, _track, cmd) => applyClipLock(clip, false, cmd.elementId),
  set_provenance: (_work, clip, _track, cmd) => {
    if (clip.provenance.some((entry) => entry.id === cmd.provenance.id)) {
      replaceItem(clip.provenance, cmd.provenance);
    } else clip.provenance.push(cmd.provenance);
  },
};

function applyClipEdit(work: ProjectedWork, cmd: ClipEdit): void {
  const { clip, track } = locateClip(work, cmd.clipId);
  const handler = CLIP_EDIT_HANDLERS[cmd.type] as (
    work: ProjectedWork,
    clip: Clip,
    track: Track,
    cmd: ClipEdit,
  ) => void;
  handler(work, clip, track, cmd);
}

function applyRemoveTrack(work: ProjectedWork, trackId: string): void {
  const track = requireItem(work.tracks, trackId);
  if (track.clips.some((clip) => clip.locks.locked || clip.locks.elementIds.length)) {
    throw new Error('只能删除空轨道，轨道含有定稿锁内容');
  }
  if (track.clips.length > 0) throw new Error('只能删除空轨道');
  if (track.kind === 'main' && work.tracks.filter((item) => item.kind === 'main').length <= 1) {
    throw new Error('作品必须保留至少一条主画轨');
  }
  work.tracks.splice(work.tracks.indexOf(track), 1);
}

function applyRemoveVariable(work: ProjectedWork, variableId: string): void {
  const variables = work.variables ?? [];
  const variable = requireItem(variables, variableId);
  const clips = work.tracks.flatMap((track) => track.clips);
  const referencingClip = clips.find((clip) =>
    Array.from(clipVariableReferences(clip)).some((ref) => ref.id === variable.id),
  );
  if (referencingClip) {
    throw new Error(
      `片段「${referencingClip.title || referencingClip.id}」仍在引用「${variable.label}」，不能删除`,
    );
  }
  variables.splice(variables.indexOf(variable), 1);
}

/** 统一计算换肤命令对单条转场的目标种类与时长，供草稿执行与定稿锁检查共用。 */
export function resolveStyleKitTransition(
  cmd: ApplyStyleKitCommand,
  transition: Pick<TransitionSpec, 'kind' | 'durationTicks'>,
  index: number,
): { kind: TransitionSpec['kind']; durationTicks: number } | null {
  const palette = cmd.transitionPalette;
  const target =
    palette && palette.length > 0 ? palette[index % palette.length] : cmd.preferredTransition;
  if (!target) return null;
  if (cmd.preserveTransitionKinds) {
    if (transition.kind === 'cut') return { kind: 'cut', durationTicks: 0 };
    return { kind: transition.kind, durationTicks: target.durationTicks };
  }
  return {
    kind: target.type,
    durationTicks: target.type === 'cut' ? 0 : target.durationTicks,
  };
}

/** 风格包只覆盖指定维度，保留配方、转场端点、方向、曲线与音效。 */
function applyStyleKit(work: ProjectedWork, cmd: ApplyStyleKitCommand): void {
  work.visualTheme = cmd.visualTheme;
  work.templateContext = {
    ...work.templateContext,
    styleKitId: cmd.styleKitId,
  };
  // 应用风格包不能替换用户已选的创作指导。
  if (cmd.blueprintId && !work.templateContext.guide)
    work.templateContext.blueprintId = cmd.blueprintId;
  if (cmd.audioMix) work.audioMix = cmd.audioMix;
  if (!cmd.preferredTransition && !cmd.transitionPalette?.length) return;
  const locked = new Set<string>();
  if (cmd.skipLockedTransitions) {
    for (const clip of work.tracks.flatMap((track) => track.clips)) {
      if (clip.locks.locked) locked.add(clip.id);
    }
  }
  for (let i = 0; i < work.transitions.length; i += 1) {
    const transition = work.transitions[i];
    if (!transition || locked.has(transition.fromClipId) || locked.has(transition.toClipId)) {
      continue;
    }
    const next = resolveStyleKitTransition(cmd, transition, i);
    if (!next) continue;
    transition.kind = next.kind;
    transition.durationTicks = next.durationTicks;
  }
}

type WorkCommandHandlers = {
  [K in WorkLevelCommand['type']]: (
    work: ProjectedWork,
    cmd: Extract<WorkLevelCommand, { type: K }>,
  ) => void;
};

const WORK_COMMAND_HANDLERS: WorkCommandHandlers = {
  apply_style_kit: applyStyleKit,
  add_clip: (work, cmd) => {
    requireItem(work.tracks, cmd.trackId).clips.push(cmd.clip);
  },
  add_track: (work, cmd) => {
    if (work.tracks.some((item) => item.id === cmd.track.id)) {
      throw new Error('轨道标识已存在：' + cmd.track.id);
    }
    const next = { ...cmd.track, clips: [] };
    const at =
      cmd.index === undefined ? work.tracks.length : Math.min(cmd.index, work.tracks.length);
    work.tracks.splice(at, 0, next);
  },
  remove_track: (work, cmd) => applyRemoveTrack(work, cmd.trackId),
  set_track_audio: (work, cmd) => {
    const track = requireItem(work.tracks, cmd.trackId);
    // 历史轨道的缺省值有意义，局部更新不能清除其他混音设置。
    if (cmd.muted !== undefined) track.muted = cmd.muted;
    if (cmd.solo !== undefined) track.solo = cmd.solo;
    if (cmd.gainDb !== undefined) track.gainDb = cmd.gainDb;
  },
  set_audio_mix: (work, cmd) => {
    work.audioMix = cmd.audioMix;
  },
  set_variable: (work, cmd) => {
    const variables = (work.variables ??= []);
    if (variables.some((item) => item.id === cmd.variable.id)) replaceItem(variables, cmd.variable);
    else variables.push(cmd.variable);
  },
  remove_variable: (work, cmd) => applyRemoveVariable(work, cmd.variableId),
  set_pronunciation_dict: (work, cmd) => {
    work.pronunciationDict = cmd.rules;
  },
  set_aspect_ratio: (work, cmd) => {
    work.aspectRatio = cmd.aspectRatio;
  },
  set_cut: (work, cmd) => {
    assertCutBounds(cmd.cut, resolveTimeline(work), work.fps);
    const cuts = (work.cuts ??= []);
    if (cuts.some((c) => c.id === cmd.cut.id)) replaceItem(cuts, cmd.cut);
    else cuts.push(cmd.cut);
  },
  remove_cut: (work, cmd) => {
    const cuts = work.cuts ?? [];
    cuts.splice(cuts.indexOf(requireItem(cuts, cmd.cutId)), 1);
    if (!cuts.length) delete work.cuts;
  },
  set_visual_theme: (work, cmd) => {
    work.visualTheme = cmd.visualTheme;
  },
  register_asset: (work, cmd) => {
    work.assets.push(cmd.asset);
  },
  update_asset: (work, cmd) => replaceItem(work.assets, cmd.asset),
  add_transition: (work, cmd) => {
    work.transitions.push(cmd.transition);
  },
  update_transition: (work, cmd) => replaceItem(work.transitions, cmd.transition),
  remove_transition: (work, cmd) => {
    work.transitions.splice(
      work.transitions.indexOf(requireItem(work.transitions, cmd.transitionId)),
      1,
    );
  },
  add_annotation: (work, cmd) => {
    if (cmd.annotation.clipId) locateClip(work, cmd.annotation.clipId);
    work.annotations.push(cmd.annotation);
  },
  update_annotation: (work, cmd) => {
    if (cmd.annotation.clipId) locateClip(work, cmd.annotation.clipId);
    replaceItem(work.annotations, cmd.annotation);
  },
};

function applyCommand(work: ProjectedWork, cmd: WorkCommand): void {
  if ('clipId' in cmd) return applyClipEdit(work, cmd);
  const handler = WORK_COMMAND_HANDLERS[cmd.type] as (
    work: ProjectedWork,
    cmd: WorkLevelCommand,
  ) => void;
  handler(work, cmd);
}

/** 试执行只改隔离草稿；交还完整、有效的下一状态供执行器和修改卡检查定稿锁。 */
export function applyCommandToCopy(work: ProjectedWork, cmd: WorkCommand) {
  const draft = ProjectedWorkSchema.parse(work);
  applyCommand(draft, cmd);
  return ProjectedWorkSchema.parse(draft);
}
