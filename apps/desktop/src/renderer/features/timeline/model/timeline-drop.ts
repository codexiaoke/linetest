import {
  createMediaClip,
  isContainerTemplateId,
  type AssetRecord,
  type TrackKind,
  type WorkCommand,
} from '@linetest/contracts';
import {
  buildCosmicWidgetClip,
  buildElementClip,
  command,
  insertClipNonOverlapping,
  nextTrackMeta,
  tickFrame,
  type Send,
  type TimelineDragPayload,
  type TrackView,
  type WorkView,
} from '../../../shared/model';
import type { LaneDropPayload, LaneDropTargetId } from './timeline-types';

/** 按拖放载荷类型构建标准片段结构（不含需要宿主合成的模板与预设音频）。 */
export function buildClipFromDropPayload(
  dropped: TimelineDragPayload,
  assets: ReadonlyMap<string, AssetRecord>,
  startTick: number,
): Extract<WorkCommand, { type: 'add_clip' }>['clip'] | undefined {
  if (dropped.kind === 'primitive') {
    return buildElementClip(dropped.clipKind, startTick, crypto.randomUUID());
  }
  if (dropped.kind === 'cosmic_widget') {
    return buildCosmicWidgetClip(
      { id: dropped.widgetId, label: dropped.label },
      startTick,
      dropped.durationTicks,
    );
  }
  if (dropped.kind === 'asset') {
    const record = assets.get(dropped.assetId);
    if (!record) return undefined;
    return createMediaClip({
      asset: record,
      title: dropped.title,
      startTick,
      id: crypto.randomUUID(),
      takeId: crypto.randomUUID(),
    });
  }
  return undefined;
}

export interface DispatchLaneDropInput {
  dropped: LaneDropPayload;
  targetTrackId: LaneDropTargetId;
  dropTick: number;
  view: WorkView;
  assets: ReadonlyMap<string, AssetRecord>;
  send: Send;
  runBatch: (list: WorkCommand[]) => Promise<boolean>;
  select: (id: string, frame?: number) => void;
}

function dispatchSceneTemplateDrop(
  dropped: Extract<LaneDropPayload, { kind: 'scene_template' }>,
  input: DispatchLaneDropInput,
  targetTrack: TrackView | undefined,
): void {
  const { targetTrackId, dropTick, view, send } = input;
  if (targetTrackId === '__new_overlay__') {
    const hiddenEmpty = view.work.tracks.find((t) => t.kind === 'overlay' && t.clips.length === 0);
    void send({
      type: 'insert_scene_template',
      templateId: dropped.templateId,
      startTick: dropTick,
      ...(hiddenEmpty ? { trackId: hiddenEmpty.id } : { newTrack: true }),
    });
    return;
  }
  // 透明包装即使落到主画轨也自动落到叠加轨，避免把主画素材顶开。
  const resolvedTrackId =
    dropped.preferredTrackKind === 'overlay' && targetTrack?.kind !== 'overlay'
      ? undefined
      : targetTrack?.id;
  void send({
    type: 'insert_scene_template',
    templateId: dropped.templateId,
    startTick: dropTick,
    ...(resolvedTrackId ? { trackId: resolvedTrackId } : {}),
  });
}

function overlappingVisualMediaClipId(input: DispatchLaneDropInput): string | undefined {
  const { view, assets, dropTick } = input;
  for (const track of view.work.tracks) {
    if (track.kind !== 'main' && track.kind !== 'overlay') continue;
    for (const clip of track.clips) {
      if (clip.range.startTick > dropTick || clip.range.endTick <= dropTick) continue;
      const payload = clip.takes.find((t) => t.id === clip.activeTakeId)?.payload;
      if (payload?.kind !== 'media' || payload.stream === 'audio') continue;
      const asset = assets.get(payload.assetId);
      if (asset && (asset.kind === 'video' || asset.kind === 'image')) return clip.id;
    }
  }
  return undefined;
}

function dispatchComponentTemplateDrop(
  dropped: Extract<LaneDropPayload, { kind: 'component_template' }>,
  input: DispatchLaneDropInput,
  targetTrack: TrackView | undefined,
): void {
  const { targetTrackId, dropTick, view, send } = input;
  const singleSlotContainer =
    dropped.templateId === 'overlay_phone_mockup' || dropped.templateId === 'overlay_laptop_mockup';
  const boundId =
    isContainerTemplateId(dropped.templateId) && singleSlotContainer
      ? overlappingVisualMediaClipId(input)
      : undefined;
  const mediaOpt = boundId ? { mediaClipIds: [boundId] } : {};
  if (targetTrackId === '__new_overlay__') {
    const hiddenEmpty = view.work.tracks.find((t) => t.kind === 'overlay' && t.clips.length === 0);
    void send({
      type: 'insert_component_template',
      templateId: dropped.templateId,
      startTick: dropTick,
      ...(hiddenEmpty ? { trackId: hiddenEmpty.id } : { newTrack: true }),
      ...mediaOpt,
    });
    return;
  }
  const resolvedTrackId =
    dropped.preferredTrackKind === 'overlay' && targetTrack?.kind !== 'overlay'
      ? undefined
      : targetTrack?.id;
  void send({
    type: 'insert_component_template',
    templateId: dropped.templateId,
    startTick: dropTick,
    ...(resolvedTrackId ? { trackId: resolvedTrackId } : {}),
    ...mediaOpt,
  });
}

function dispatchPresetDrop(
  input: DispatchLaneDropInput,
  targetTrack: TrackView | undefined,
): boolean {
  const { dropped, dropTick, send } = input;
  if (dropped.kind === 'component_template') {
    dispatchComponentTemplateDrop(dropped, input, targetTrack);
    return true;
  }
  if (dropped.kind === 'scene_template') {
    dispatchSceneTemplateDrop(dropped, input, targetTrack);
    return true;
  }
  const audioTrackId = targetTrack?.kind === 'audio' ? targetTrack.id : undefined;
  if (dropped.kind === 'bgm_preset') {
    void send({
      type: 'insert_bgm_preset',
      presetId: dropped.presetId,
      startTick: dropTick,
      loopToEnd: dropTick === 0,
      ...(audioTrackId ? { trackId: audioTrackId } : {}),
    });
    return true;
  }
  if (dropped.kind === 'sfx_preset') {
    void send({
      type: 'insert_sfx',
      sfxId: dropped.sfxId,
      startTick: dropTick,
      ...(audioTrackId ? { trackId: audioTrackId } : {}),
    });
    return true;
  }
  return false;
}

function dispatchNewTrackDrop(input: DispatchLaneDropInput): void {
  const { dropped, targetTrackId, dropTick, view, assets, send, runBatch, select } = input;
  const createdClip = buildClipFromDropPayload(dropped, assets, dropTick);
  if (!createdClip) return;
  const focusFrame = tickFrame(dropTick, view.work.fps);
  if (targetTrackId === '__new_overlay__') {
    const hiddenEmpty = view.work.tracks.find((t) => t.kind === 'overlay' && t.clips.length === 0);
    if (hiddenEmpty) {
      void send(command({ type: 'add_clip', trackId: hiddenEmpty.id, clip: createdClip })).then(
        (ok) => {
          if (ok) select(createdClip.id, focusFrame);
        },
      );
      return;
    }
  }
  const newKind: TrackKind =
    targetTrackId === '__new_overlay__'
      ? 'overlay'
      : dropped.preferredTrackKind === 'voice' || dropped.preferredTrackKind === 'audio'
        ? dropped.preferredTrackKind
        : 'audio';
  const meta = nextTrackMeta(view.work.tracks, newKind, 'track-' + crypto.randomUUID().slice(0, 8));
  void runBatch([
    {
      type: 'add_track',
      track: { id: meta.id, kind: meta.kind, title: meta.title },
      index: meta.index,
    },
    { type: 'add_clip', trackId: meta.id, clip: createdClip },
  ]).then((ok) => {
    if (ok) select(createdClip.id, focusFrame);
  });
}

/** 分发素材/组件/模板/预设音频拖放到指定轨道或顶底新建区。 */
export function dispatchLaneDrop(input: DispatchLaneDropInput): void {
  const { dropped, targetTrackId, dropTick, view, assets, send } = input;
  const isNewZone = targetTrackId === '__new_overlay__' || targetTrackId === '__new_audio__';
  const targetTrack = isNewZone ? undefined : view.work.tracks.find((t) => t.id === targetTrackId);
  if (dispatchPresetDrop(input, targetTrack)) return;
  if (isNewZone) {
    dispatchNewTrackDrop(input);
    return;
  }
  const preferredKind = targetTrack?.kind ?? dropped.preferredTrackKind;
  void insertClipNonOverlapping({
    view,
    send,
    preferredKind,
    startTick: dropTick,
    durationTicks: dropped.durationTicks,
    buildClip: (resolvedStart) => {
      const built = buildClipFromDropPayload(dropped, assets, resolvedStart);
      if (!built) throw new Error('拖拽素材已不存在');
      return built;
    },
    preferredTrackId: targetTrackId,
  });
}
