import type {
  AssetRecord,
  CaptureClick,
  Clip,
  EditProposal,
  MediaPayload,
} from '@linetest/contracts';
import { clickZooms, registeredCaptureEvents } from '../../../domains/capture/index.js';
import type { ToolContext } from '../tool-context.js';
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

function collectZoomExclusions(proposal: EditProposal, disabledZooms: ReadonlySet<string>) {
  const excluded = new Set(disabledZooms);
  const switched = new Map<string, string>();
  for (const cmd of proposal.commands) {
    if (cmd.type === 'switch_take') switched.set(cmd.clipId, cmd.takeId);
    if ((cmd.type === 'add_effect' || cmd.type === 'update_effect') && cmd.effect.kind === 'zoom') {
      excluded.add(cmd.clipId);
    }
  }
  return { excluded, switched };
}

function shouldApplyAutoZoom(
  clip: Clip,
  video: AssetRecord,
  state: { excluded: ReadonlySet<string>; switched: ReadonlyMap<string, string> },
): boolean {
  // 同卡建片后又换版时，不把初始录屏的点击加到另一版画面上。
  if (state.switched.has(clip.id) && state.switched.get(clip.id) !== clip.activeTakeId)
    return false;
  if (state.excluded.has(clip.id) || clip.effects.some((e) => e.kind === 'zoom')) return false;
  return video.location.kind === 'archived' && video.location.path.startsWith('assets/captures/');
}

async function loadCaptureClicks(
  ctx: ToolContext,
  video: AssetRecord,
  cache: Map<string, CaptureClick[]>,
): Promise<CaptureClick[]> {
  const existing = cache.get(video.id);
  if (existing) return existing;
  ctx.request.throwIfAborted();
  let clicks: CaptureClick[];
  try {
    ({ clicks } = await registeredCaptureEvents(ctx.editor.repo.directory, video));
  } catch {
    throw new Error('无法读取录屏点击记录，请检查记录或关闭自动推近后重试');
  }
  ctx.request.throwIfAborted();
  cache.set(video.id, clicks);
  return clicks;
}

function extractVisualVideoTarget(
  cmd: EditProposal['commands'][number],
  assets: readonly AssetRecord[],
) {
  if (cmd.type !== 'add_clip' && cmd.type !== 'add_take') return undefined;
  const payload =
    cmd.type === 'add_take'
      ? cmd.take.payload
      : cmd.clip.takes.find((t) => t.id === cmd.clip.activeTakeId)?.payload;
  if (payload?.kind !== 'media' || payload.stream !== 'visual') return undefined;
  const video = assets.find((a) => a.id === payload.assetId);
  if (video?.kind !== 'video') return undefined;
  return { cmd, payload, video };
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
  const { work, editor } = ctx;
  const zoomState = collectZoomExclusions(proposal, options.disabledZooms);
  const byAsset = new Map<string, CaptureClick[]>();
  let autoZoomClicks = 0;
  let existingClip = false;
  let hasVideo = false;
  for (const rawCmd of proposal.commands) {
    const target = extractVisualVideoTarget(rawCmd, work.assets);
    if (!target) continue;
    hasVideo = true;
    if (target.cmd.type === 'add_take') {
      existingClip = true;
      continue;
    }
    if (!shouldApplyAutoZoom(target.cmd.clip, target.video, zoomState)) continue;
    const clicks = await loadCaptureClicks(ctx, target.video, byAsset);
    if (!clicks.length) continue;
    const duration = target.cmd.clip.range.endTick - target.cmd.clip.range.startTick;
    const zooms = clickZooms(
      localClicks(clicks, target.payload, duration, target.video.durationTicks),
      duration,
    );
    target.cmd.clip.effects.push(...zooms);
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
