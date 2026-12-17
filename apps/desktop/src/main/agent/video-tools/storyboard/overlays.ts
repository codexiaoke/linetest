import { randomUUID } from 'node:crypto';
import {
  ClipSchema,
  TICKS_PER_SECOND,
  isContainerTemplateId,
  type Clip,
  type TickRange,
} from '@linetest/contracts';
import type { ContainerLayout } from '@linetest/scene-runtime';
import type { ToolContext } from '../tool-context.js';
import { placeMedia } from '../propose/container-proposal.js';
import {
  allocateOverlayTrack,
  materializeDraftTemplate,
  type DraftBuildState,
  type StoryboardScene,
} from './helpers.js';

type SceneOverlay = NonNullable<StoryboardScene['overlays']>[number];

function resolveOverlayRange(
  sceneRange: TickRange,
  overlay: SceneOverlay,
  defaultDurationTicks: number,
): TickRange {
  const offset = Math.round((overlay.offsetSec ?? 0) * TICKS_PER_SECOND);
  const startTick = Math.min(sceneRange.endTick - 30_000, sceneRange.startTick + offset);
  const desired =
    overlay.durationSec !== undefined
      ? Math.round(overlay.durationSec * TICKS_PER_SECOND)
      : Math.min(defaultDurationTicks, sceneRange.endTick - startTick);
  const endTick = Math.min(sceneRange.endTick, Math.max(startTick + 30_000, startTick + desired));
  return { startTick, endTick };
}

function bindOverlayContainerSlots(
  ctx: ToolContext,
  state: DraftBuildState,
  input: {
    readonly overlay: SceneOverlay;
    readonly layout: ContainerLayout;
    readonly range: TickRange;
    readonly mainClip: Clip;
    readonly mainIsVisualMedia: boolean;
  },
): string[] {
  const { overlay, layout, range, mainClip, mainIsVisualMedia } = input;
  const boundIds: string[] = [];
  if (overlay.bindMainClip && mainIsVisualMedia) {
    state.commands.push(...placeMedia(mainClip, layout, 0));
    boundIds.push(mainClip.id);
  }
  if (overlay.insetAssetId) {
    const asset = ctx.work.assets.find(
      (a) => a.id === overlay.insetAssetId && (a.kind === 'video' || a.kind === 'image'),
    );
    if (!asset) throw new Error('画中画小窗素材不存在或不是视频/图片：' + overlay.insetAssetId);
    const insetTrack = allocateOverlayTrack(state, range);
    const insetClipId = randomUUID();
    const insetClip = ClipSchema.parse({
      id: insetClipId,
      title: overlay.title ?? '画中画小窗',
      activeTakeId: 'original',
      range,
      takes: [
        {
          id: 'original',
          label: '小窗素材',
          payload: { kind: 'media', stream: 'visual', assetId: asset.id },
        },
      ],
    });
    state.commands.push({ type: 'add_clip', trackId: insetTrack.id, clip: insetClip });
    state.createdOverlayClipIds.push(insetClipId);
    state.occupied.push({ clipId: insetClipId, trackId: insetTrack.id, range });
    const slotIndex = Math.min(layout['16:9'].length - 1, boundIds.length || 1);
    state.commands.push(...placeMedia(insetClip, layout, slotIndex));
    if (!boundIds.length && layout['16:9'].length > 1) boundIds.push(mainClip.id);
    boundIds.push(insetClipId);
  }
  return boundIds;
}

/** 为单幕展开叠加层（透明包装或素材容器），自动分配不重叠叠加轨并绑定容器槽位。 */
export function appendSceneOverlays(
  ctx: ToolContext,
  state: DraftBuildState,
  scene: StoryboardScene,
  options: {
    readonly sceneRange: TickRange;
    readonly mainClip: Clip;
    readonly mainIsVisualMedia: boolean;
  },
): void {
  if (!scene.overlays?.length) return;
  for (const overlay of scene.overlays) {
    const built = materializeDraftTemplate(ctx, state, {
      templateId: overlay.templateId,
      props: overlay.props,
      title: overlay.title ?? scene.title,
    });
    const range = resolveOverlayRange(options.sceneRange, overlay, built.durationTicks);
    let containerMediaClipIds: string[] = [];
    if (isContainerTemplateId(overlay.templateId) && built.layout) {
      containerMediaClipIds = bindOverlayContainerSlots(ctx, state, {
        overlay,
        layout: built.layout,
        range,
        mainClip: options.mainClip,
        mainIsVisualMedia: options.mainIsVisualMedia,
      });
    }
    const overlayTrack = allocateOverlayTrack(state, range);
    const overlayClipId = randomUUID();
    state.commands.push({
      type: 'add_clip',
      trackId: overlayTrack.id,
      clip: ClipSchema.parse({
        id: overlayClipId,
        title: overlay.title ?? built.takeLabel,
        activeTakeId: 'original',
        range,
        takes: [
          {
            id: 'original',
            label: built.takeLabel,
            payload: {
              ...built.payload,
              ...(containerMediaClipIds.length ? { containerMediaClipIds } : {}),
            },
          },
        ],
      }),
    });
    state.createdOverlayClipIds.push(overlayClipId);
    state.occupied.push({ clipId: overlayClipId, trackId: overlayTrack.id, range });
  }
}
