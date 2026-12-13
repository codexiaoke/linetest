import type { CaptureClick, EditProposal, MediaPayload } from '@linetest/contracts';
import { clickZooms } from '../capture-edit.js';
import { registeredCaptureEvents } from '../capture-events.js';
import type { ToolContext } from './tool-context.js';
import { proposeMediaEdit } from './video-original-audio.js';

/** 与画面求值共用左闭右开的原片取段语义。隐式窗口经裁切后仍从原来的播放原点换算。 */
function localClicks(
  clicks: CaptureClick[],
  media: MediaPayload,
  duration: number,
  sourceDuration: number | undefined,
) {
  const playback = media.playback;
  // 定格和循环无法把一次点击唯一映射到片段时间。
  if (playback?.mode === 'freeze' || playback?.loop) return [];
  const speed = playback?.speed ?? 1;
  const origin = media.implicitPlaybackOrigin;
  const range = origin ? undefined : media.sourceRange;
  const start = range?.startTick ?? 0;
  const end =
    range?.endTick ?? sourceDuration ?? Math.ceil((origin?.durationTicks ?? duration) * speed);
  return clicks.flatMap((click) => {
    if (click.tick < start || click.tick >= end) return [];
    const offset = playback?.reverse ? end - 1 - click.tick : click.tick - start;
    const tick = Math.ceil(offset / speed) - (origin?.offsetTicks ?? 0);
    return tick >= 0 && tick < duration ? [{ ...click, tick }] : [];
  });
}

/** 仅为新建片段的当前画面补点击推近。候选共享片段特效，替换时须原样保留。 */
export async function proposeMediaPlacement(
  ctx: ToolContext,
  proposal: EditProposal,
  options: {
    disabledZooms: ReadonlySet<string>;
    supersedesCardId?: string | undefined;
    audioDrafts?: Map<string, Buffer>;
  },
) {
  const { work, request, editor } = ctx;
  const excluded = new Set(options.disabledZooms);
  const switched = new Map<string, string>();
  for (const cmd of proposal.commands) {
    if (cmd.type === 'switch_take') switched.set(cmd.clipId, cmd.takeId);
    if ((cmd.type === 'add_effect' || cmd.type === 'update_effect') && cmd.effect.kind === 'zoom')
      excluded.add(cmd.clipId);
  }
  const byAsset = new Map<string, CaptureClick[]>();
  let autoZoomClicks = 0;
  let existingClip = false;
  let hasVideo = false;
  for (const cmd of proposal.commands) {
    if (cmd.type !== 'add_clip' && cmd.type !== 'add_take') continue;
    const payload =
      cmd.type === 'add_take'
        ? cmd.take.payload
        : cmd.clip.takes.find((t) => t.id === cmd.clip.activeTakeId)?.payload;
    if (payload?.kind !== 'media' || payload.stream !== 'visual') continue;
    const video = work.assets.find((a) => a.id === payload.assetId);
    if (video?.kind !== 'video') continue;
    hasVideo = true;
    if (cmd.type === 'add_take') {
      existingClip = true;
      continue;
    }
    const { clip } = cmd;
    // 同卡建片后又换版时，不把初始录屏的点击加到另一版画面上。
    if (switched.has(clip.id) && switched.get(clip.id) !== clip.activeTakeId) continue;
    if (excluded.has(clip.id) || clip.effects.some((e) => e.kind === 'zoom')) continue;
    if (video.location.kind !== 'archived' || !video.location.path.startsWith('assets/captures/'))
      continue;
    let clicks = byAsset.get(video.id);
    if (!clicks) {
      request.throwIfAborted();
      try {
        ({ clicks } = await registeredCaptureEvents(editor.repo.directory, video));
      } catch {
        throw new Error('无法读取录屏点击记录，请检查记录或关闭自动推近后重试');
      }
      request.throwIfAborted();
      byAsset.set(video.id, clicks);
    }
    if (!clicks.length) continue;
    const duration = clip.range.endTick - clip.range.startTick;
    const zooms = clickZooms(localClicks(clicks, payload, duration, video.durationTicks), duration);
    clip.effects.push(...zooms);
    autoZoomClicks += zooms.length;
  }
  if (editor.repo.work !== ctx.base.accepted) throw new Error('读取点击记录期间作品已变化，请重试');
  const placement = await proposeMediaEdit(
    ctx,
    proposal,
    options.supersedesCardId,
    options.audioDrafts,
  );
  return {
    ...placement,
    ...(hasVideo && { autoZoomClicks }),
    ...(existingClip && { autoZoomSkipped: 'existing_clip' as const }),
  };
}
