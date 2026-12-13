import { clipVariableReferences, ProjectedWorkSchema, type WorkCommand } from '@linetest/contracts';
import { moveClip, removeClip, splitClip } from './clip-placement.js';
import { cropClipWindow, visibleRange } from './clip-window.js';
import { assertCutBounds } from './cuts.js';
import { resolveTimeline, type ProjectedWork } from './timeline-resolver.js';
import { locateClip, replaceItem, requireItem } from './work-lookup.js';

type ClipEdit = Extract<WorkCommand, { clipId: string }>;
function applyClipEdit(work: ProjectedWork, cmd: ClipEdit) {
  const { clip, track } = locateClip(work, cmd.clipId);
  switch (cmd.type) {
    case 'remove_clip':
      return removeClip(work, clip, track, cmd.closeGap);
    case 'move_clip':
      return moveClip(work, clip, track, requireItem(work.tracks, cmd.trackId), cmd.startTick);
    case 'trim_clip':
      return cropClipWindow(work, clip, visibleRange(work, clip), cmd.range);
    case 'split_clip':
      return splitClip(work, clip, track, cmd.atTick, cmd.newClipId);
    case 'add_take':
      clip.takes.push(cmd.take);
      return;
    case 'edit_take': {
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
      return;
    }
    case 'set_media_playback': {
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
      return;
    }
    case 'switch_take':
      clip.activeTakeId = requireItem(clip.takes, cmd.takeId).id;
      return;
    case 'remove_take': {
      const take = requireItem(clip.takes, cmd.takeId);
      clip.takes.splice(clip.takes.indexOf(take), 1);
      const [remaining] = clip.takes;
      if (!remaining) throw new Error('片段必须保留至少一个候选');
      if (clip.activeTakeId === take.id) clip.activeTakeId = remaining.id;
      return;
    }
    case 'set_anchor':
      if (cmd.anchor) clip.anchor = cmd.anchor;
      else delete clip.anchor;
      return;
    case 'set_transform':
      if (cmd.aspectRatio === '9:16') clip.aspectOverrides['9:16'] = cmd.transform;
      else clip.transform = cmd.transform;
      return;
    case 'add_effect':
      clip.effects.push(cmd.effect);
      return;
    case 'update_effect':
      return replaceItem(clip.effects, cmd.effect);
    case 'remove_effect':
      clip.effects.splice(clip.effects.indexOf(requireItem(clip.effects, cmd.effectId)), 1);
      return;
    case 'update_primitive': {
      const { payload } = requireItem(clip.takes, cmd.takeId);
      if (payload.kind !== 'primitive_scene') throw new Error('目标候选不包含原语');
      return replaceItem(payload.objects, cmd.object);
    }
    case 'lock_clip':
      if (cmd.elementId === undefined) clip.locks.locked = true;
      else if (!clip.locks.elementIds.includes(cmd.elementId))
        clip.locks.elementIds.push(cmd.elementId);
      return;
    case 'unlock_clip':
      if (cmd.elementId === undefined) clip.locks.locked = false;
      else clip.locks.elementIds = clip.locks.elementIds.filter((id) => id !== cmd.elementId);
      return;
    case 'set_provenance':
      if (clip.provenance.some((entry) => entry.id === cmd.provenance.id))
        replaceItem(clip.provenance, cmd.provenance);
      else clip.provenance.push(cmd.provenance);
      return;
  }
}

function applyCommand(work: ProjectedWork, cmd: WorkCommand): void {
  if ('clipId' in cmd) return applyClipEdit(work, cmd);
  switch (cmd.type) {
    case 'add_clip':
      requireItem(work.tracks, cmd.trackId).clips.push(cmd.clip);
      return;
    case 'add_track': {
      if (work.tracks.some((item) => item.id === cmd.track.id))
        throw new Error('轨道标识已存在：' + cmd.track.id);
      const next = { ...cmd.track, clips: [] };
      const at =
        cmd.index === undefined ? work.tracks.length : Math.min(cmd.index, work.tracks.length);
      work.tracks.splice(at, 0, next);
      return;
    }
    case 'remove_track': {
      const track = requireItem(work.tracks, cmd.trackId);
      if (track.clips.some((clip) => clip.locks.locked || clip.locks.elementIds.length))
        throw new Error('只能删除空轨道，轨道含有定稿锁内容');
      if (track.clips.length > 0) throw new Error('只能删除空轨道');
      if (track.kind === 'main' && work.tracks.filter((item) => item.kind === 'main').length <= 1)
        throw new Error('作品必须保留至少一条主画轨');
      work.tracks.splice(work.tracks.indexOf(track), 1);
      return;
    }
    case 'set_track_audio': {
      const track = requireItem(work.tracks, cmd.trackId);
      // 历史轨道的缺省值有意义，局部更新不能清除其他混音设置。
      if (cmd.muted !== undefined) track.muted = cmd.muted;
      if (cmd.solo !== undefined) track.solo = cmd.solo;
      if (cmd.gainDb !== undefined) track.gainDb = cmd.gainDb;
      return;
    }
    case 'set_audio_mix':
      work.audioMix = cmd.audioMix;
      return;
    case 'set_variable': {
      const variables = (work.variables ??= []);
      if (variables.some((item) => item.id === cmd.variable.id))
        replaceItem(variables, cmd.variable);
      else variables.push(cmd.variable);
      return;
    }
    case 'remove_variable': {
      const variables = work.variables ?? [];
      const variable = requireItem(variables, cmd.variableId);
      for (const track of work.tracks) {
        for (const clip of track.clips) {
          if (Array.from(clipVariableReferences(clip)).some((ref) => ref.id === variable.id))
            throw new Error(
              `片段「${clip.title || clip.id}」仍在引用「${variable.label}」，不能删除`,
            );
        }
      }
      variables.splice(variables.indexOf(variable), 1);
      return;
    }
    case 'set_pronunciation_dict':
      work.pronunciationDict = cmd.rules;
      return;
    case 'set_aspect_ratio':
      work.aspectRatio = cmd.aspectRatio;
      return;
    case 'set_cut': {
      assertCutBounds(cmd.cut, resolveTimeline(work), work.fps);
      const cuts = (work.cuts ??= []);
      if (cuts.some((c) => c.id === cmd.cut.id)) replaceItem(cuts, cmd.cut);
      else cuts.push(cmd.cut);
      return;
    }
    case 'remove_cut': {
      const cuts = work.cuts ?? [];
      cuts.splice(cuts.indexOf(requireItem(cuts, cmd.cutId)), 1);
      if (!cuts.length) delete work.cuts;
      return;
    }
    case 'set_visual_theme':
      work.visualTheme = cmd.visualTheme;
      return;
    case 'register_asset':
      work.assets.push(cmd.asset);
      return;
    case 'update_asset':
      return replaceItem(work.assets, cmd.asset);
    case 'add_transition':
      work.transitions.push(cmd.transition);
      return;
    case 'update_transition':
      return replaceItem(work.transitions, cmd.transition);
    case 'remove_transition':
      work.transitions.splice(
        work.transitions.indexOf(requireItem(work.transitions, cmd.transitionId)),
        1,
      );
      return;
    case 'add_annotation':
    case 'update_annotation':
      if (cmd.annotation.clipId) locateClip(work, cmd.annotation.clipId);
      if (cmd.type === 'add_annotation') work.annotations.push(cmd.annotation);
      else replaceItem(work.annotations, cmd.annotation);
      return;
  }
}

/** 试执行只改隔离草稿；交还完整、有效的下一状态供执行器和修改卡检查定稿锁。 */
export function applyCommandToCopy(work: ProjectedWork, cmd: WorkCommand) {
  const draft = ProjectedWorkSchema.parse(work);
  applyCommand(draft, cmd);
  return ProjectedWorkSchema.parse(draft);
}
