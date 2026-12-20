import { randomUUID } from 'node:crypto';
import {
  ClipSchema,
  TransformSchema,
  type AssetRecord,
  type Clip,
  type EffectSpec,
  type MediaPayload,
  type ShotComposition,
} from '@linetest/contracts';
import { buildSmartZoomEffect, resolveSmartZoomRegion, secToTicks } from '@linetest/core';
import { directorAssetPath, takeCommands, type ToolContext } from '../tool-context.js';
import { transitionIn } from './audio-package.js';
import { isVisual, type EditDraft, type TimelineOp } from './edit-draft.js';

type Place = Extract<TimelineOp, { op: 'place_media' }>;
type Update = Extract<TimelineOp, { op: 'update_clip' }>;
type MediaOp = Place | Update;
type Privacy = NonNullable<MediaOp['privacyBlur']>;

function assetFor(ctx: ToolContext, id: string) {
  const asset = ctx.work.assets.find((a) => a.id === id);
  if (!asset || !['video', 'audio', 'image'].includes(asset.kind))
    throw new Error('找不到可入轨的素材：' + id);
  if (asset.kind === 'image' || asset.durationTicks) return asset;
  const durationTicks = ctx.services.analysis?.understanding(id)?.durationTicks;
  return durationTicks ? { ...asset, durationTicks } : asset;
}

function playbackSpeed(op: MediaOp, old?: MediaPayload) {
  return op.speed ?? (old?.playback?.mode === 'play' ? old.playback.speed : 1);
}
function sourceWindow(asset: AssetRecord, op: MediaOp, old?: MediaPayload) {
  const startTick =
    op.inSec === undefined ? (old?.sourceRange?.startTick ?? 0) : secToTicks(op.inSec);
  const speed = playbackSpeed(op, old);
  const endTick =
    op.outSec !== undefined
      ? secToTicks(op.outSec)
      : op.durationSec !== undefined
        ? startTick + secToTicks(op.durationSec)
        : (old?.sourceRange?.endTick ?? asset.durationTicks);
  if (!endTick || endTick <= startTick) throw new Error('请检查素材入出点或指定时长');
  if (asset.durationTicks && endTick > asset.durationTicks) throw new Error('素材出点超出原片时长');
  return {
    speed,
    sourceRange: { startTick, endTick },
    duration: Math.round((endTick - startTick) / speed),
  };
}

function timedMedia(asset: AssetRecord, op: MediaOp, old?: MediaPayload) {
  const { speed, sourceRange, duration } = sourceWindow(asset, op, old);
  const payload: MediaPayload = {
    kind: 'media',
    assetId: asset.id,
    stream: asset.kind === 'audio' ? 'audio' : 'visual',
    sourceRange,
    playback: {
      mode: 'play',
      speed,
      loop: false,
      reverse: old?.playback?.mode === 'play' && old.playback.reverse,
    },
  };
  if (
    asset.kind === 'video' &&
    (op.keepAudio === false || (op.keepAudio === undefined && old?.sourceAudio?.mode === 'off'))
  )
    payload.sourceAudio = { mode: 'off' };
  return { payload, duration };
}

function compositionFor(ctx: ToolContext, clip: Clip) {
  const payload = clip.takes.find((t) => t.id === clip.activeTakeId)?.payload;
  if (payload?.kind !== 'media') return;
  const result = ctx.services.analysis?.understanding(payload.assetId);
  const tick = payload.sourceRange?.startTick ?? 0;
  return (
    result?.shots.find((s) => s.startTick <= tick && tick < s.endTick)?.composition ??
    result?.composition
  );
}

function privacyBoxes({ target = 'face' }: Privacy, composition?: ShotComposition) {
  if (typeof target === 'object') return [target];
  const boxes = target === 'text' ? composition?.text : composition?.faces;
  if (!boxes?.length) throw new Error('未检测到要模糊的区域，请明确指定隐私矩形');
  return boxes.map((box) => resolveSmartZoomRegion(box));
}

/** 更新复用特效 ID。多个隐私框逐个遮挡，识别不到目标时禁止猜测位置。 */
function replaceEffects(
  draft: EditDraft,
  clip: Clip,
  kind: EffectSpec['kind'],
  effects: EffectSpec[],
) {
  const old = clip.effects.filter((e) => e.kind === kind);
  for (const [i, effect] of effects.entries()) {
    const previous = old[i];
    if (previous)
      draft.add({ type: 'update_effect', clipId: clip.id, effect: { ...effect, id: previous.id } });
    else draft.add({ type: 'add_effect', clipId: clip.id, effect });
  }
  for (const e of old.slice(effects.length))
    draft.add({ type: 'remove_effect', clipId: clip.id, effectId: e.id });
}

function setTransform(draft: EditDraft, clip: Clip, { transform, fit }: MediaOp) {
  if (transform === undefined && !fit) return;
  const aspectRatio = draft.work.aspectRatio;
  const original =
    transform === null
      ? {}
      : { ...clip.transform, ...(aspectRatio === '9:16' && clip.aspectOverrides['9:16']) };
  const value = TransformSchema.parse({
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    rotationDegrees: 0,
    opacity: 1,
    blendMode: 'normal',
    fit: 'contain',
    ...original,
    ...transform,
    ...(fit && { fit }),
  });
  draft.add({ type: 'set_transform', clipId: clip.id, aspectRatio, transform: value });
}

function setZoom(
  draft: EditDraft,
  clip: Clip,
  zoom: MediaOp['zoom'],
  composition?: ShotComposition,
) {
  draft.disabledZooms.add(clip.id);
  const { target, scale, mode, easing } = typeof zoom === 'object' && zoom ? zoom : {};
  replaceEffects(
    draft,
    clip,
    'zoom',
    zoom
      ? [
          buildSmartZoomEffect({
            id: randomUUID(),
            durationTicks: clip.range.endTick - clip.range.startTick,
            ...(target && { target }),
            ...(scale && { scale }),
            ...(mode && { mode }),
            ...(easing && { easing }),
            ...(composition && { composition }),
          }),
        ]
      : [],
  );
}

function decorate(ctx: ToolContext, draft: EditDraft, clip: Clip, op: MediaOp) {
  const durationTicks = clip.range.endTick - clip.range.startTick;
  const range = { startTick: 0, endTick: durationTicks };
  const { zoom, colorGrade, privacyBlur, audioGainDb } = op;
  setTransform(draft, clip, op);
  const composition = zoom || privacyBlur ? compositionFor(ctx, clip) : undefined;
  if (zoom !== undefined) setZoom(draft, clip, zoom, composition);
  if (colorGrade !== undefined) {
    const grade = typeof colorGrade === 'string' ? { preset: colorGrade } : colorGrade;
    replaceEffects(
      draft,
      clip,
      'color_grade',
      grade ? [{ id: randomUUID(), kind: 'color_grade', range, ...grade }] : [],
    );
  }
  if (privacyBlur !== undefined) {
    const boxes = privacyBlur ? privacyBoxes(privacyBlur, composition) : [];
    replaceEffects(
      draft,
      clip,
      'privacy',
      boxes.map((region) => ({ id: randomUUID(), kind: 'privacy', range, region, mode: 'blur' })),
    );
  }
  if (audioGainDb !== undefined && !(op.op === 'place_media' && op.syncVoice))
    replaceEffects(draft, clip, 'gain', [
      { id: randomUUID(), kind: 'gain', range, gainDb: audioGainDb },
    ]);
  transitionIn(draft, clip.id, op.transitionIn);
}

function placementMedia(
  asset: AssetRecord,
  op: Place,
): { payload: MediaPayload; duration: number } {
  if (op.syncVoice && (asset.kind !== 'video' || playbackSpeed(op) !== 1))
    throw new Error('syncVoice 仅支持原速视频，请使用视频素材并将 speed 设为 1');
  return asset.kind === 'image'
    ? {
        duration: secToTicks(op.durationSec ?? 4),
        payload: { kind: 'media', assetId: asset.id, stream: 'visual' },
      }
    : timedMedia(asset, op.syncVoice ? { ...op, keepAudio: false } : op);
}

/** 先确定素材取段与实际播放时长，再按投影落轨、补齐修饰和转场。 */
export function placeMedia(ctx: ToolContext, draft: EditDraft, op: Place) {
  const asset = assetFor(ctx, op.assetId);
  const { duration, payload } = placementMedia(asset, op);
  const { trackId, range } = draft.place(
    asset.kind === 'audio' && op.track === 'main' ? 'audio' : op.track,
    op.atSec,
    duration,
  );
  const track = draft.work.tracks.find((t) => t.id === trackId);
  if (!track || (asset.kind === 'audio' ? track.kind !== 'audio' : !isVisual(track.kind)))
    throw new Error('素材与目标轨道类型不匹配');
  const title = op.title ?? directorAssetPath(asset).path.split('/').at(-1);
  const clip = ClipSchema.parse({
    id: randomUUID(),
    range,
    title,
    activeTakeId: 'original',
    takes: [{ id: 'original', label: title, payload }],
  });
  draft.add({ type: 'add_clip', trackId, clip });
  if (op.syncVoice && payload.sourceRange) {
    draft.videoAudio.set(clip.id, {
      enhanced: Boolean(op.enhanceVoice),
      sync: { range, sourceRange: payload.sourceRange, title: clip.title, gainDb: op.audioGainDb },
    });
  } else if (op.enhanceVoice) draft.videoAudio.set(clip.id, { enhanced: true });
  decorate(
    ctx,
    draft,
    clip,
    asset.kind === 'image' && op.zoom === undefined ? { ...op, zoom: { mode: 'ken_burns' } } : op,
  );
}

function updatePayload(ctx: ToolContext, clip: Clip, op: Update) {
  const old = clip.takes.find((t) => t.id === clip.activeTakeId)?.payload;
  const window = op.inSec !== undefined || op.outSec !== undefined || op.speed !== undefined;
  if (!window && op.keepAudio === undefined) return;
  if (old?.kind !== 'media') throw new Error('只有媒体片段可以调整源取段、速度或原声');
  const asset = assetFor(ctx, old.assetId);
  if (asset.kind === 'image' || (op.keepAudio !== undefined && asset.kind !== 'video'))
    throw new Error('素材不支持该取段或原声操作');
  if (window) return timedMedia(asset, op, old);
  const payload = { ...old };
  if (op.keepAudio) delete payload.sourceAudio;
  else payload.sourceAudio = { mode: 'off' };
  return { payload, duration: undefined };
}

/** 原片取段、变速与原声绑定在候选上，切换后仍可选择原版本。 */
export function updateClip(ctx: ToolContext, draft: EditDraft, op: Update) {
  const { clipId, activeTakeId } = op;
  if (activeTakeId) draft.add({ type: 'switch_take', clipId, takeId: activeTakeId });
  const change = updatePayload(ctx, draft.target(clipId).clip, op);
  const duration =
    change?.duration ?? (op.durationSec === undefined ? undefined : secToTicks(op.durationSec));
  const ripple = op.ripple && (op.inSec !== undefined || op.outSec !== undefined);
  draft.adjust(clipId, op, duration, ripple);
  if (change)
    draft.add(...takeCommands(clipId, randomUUID(), op.title ?? '调整素材', change.payload));
  decorate(ctx, draft, draft.target(clipId).clip, op);
}
