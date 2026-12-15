import type { CSSProperties } from 'react';
import type { CanvasSelectionContext } from '@linetest/contracts';
import type { EvaluatedFrame, FrameViewport } from '@linetest/scene-runtime';
import { boxStyle, elementStyle } from './canvas-layout';
import s from '../PreviewMonitor.module.css';

type Layer = EvaluatedFrame['layers'][number];

function layerClipPath(layer: Layer, view: FrameViewport): string | undefined {
  const { box: p, offsetX, offsetY, wipe, wipeRect } = layer;
  if (wipeRect) {
    const left = Math.max(0, (wipeRect.x - (p.x + offsetX)) / p.width);
    const top = Math.max(0, (wipeRect.y - (p.y + offsetY)) / p.height);
    const right = Math.max(0, 1 - (wipeRect.x + wipeRect.width - (p.x + offsetX)) / p.width);
    const bottom = Math.max(0, 1 - (wipeRect.y + wipeRect.height - (p.y + offsetY)) / p.height);
    return `inset(${top * 100}% ${right * 100}% ${bottom * 100}% ${left * 100}%)`;
  }
  if (wipe < 1) {
    const right = Math.max(0, (1 - (wipe * view.widthPx - (p.x + offsetX)) / p.width) * 100);
    return `inset(0 ${right}% 0 0)`;
  }
  return undefined;
}

function hitLayerStyle(layer: Layer, view: FrameViewport): CSSProperties {
  const p = layer.box;
  const clipPath = layerClipPath(layer, view);
  const scalePart = layer.transitionScale !== 1 ? ' scale(' + layer.transitionScale + ')' : '';
  return {
    ...boxStyle({
      x: (p.x + layer.offsetX) / view.widthPx,
      y: (p.y + layer.offsetY) / view.heightPx,
      width: p.width / view.widthPx,
      height: p.height / view.heightPx,
    }),
    transform: 'rotate(' + layer.rotationDegrees + 'deg)' + scalePart,
    ...(clipPath ? { clipPath } : {}),
  };
}

function isLayerPassthrough(layer: Layer, hasVisibleElements: boolean): boolean {
  const isSubtitle = layer.kind === 'narration' || layer.trackKind === 'cue';
  // 字幕及非主画的无背景图层透传空白区域点击，避免全屏外框遮挡底层元素。
  return (
    isSubtitle ||
    (layer.trackKind !== 'main' && !layer.media && !layer.surface && hasVisibleElements)
  );
}

/** 渲染工作台命中叠层，支持点选画面片段或元素并直接引用给导演。 */
export function SceneHitLayers({
  layers,
  view,
  selectionBase,
  svg,
  pick,
  attach,
}: {
  layers: EvaluatedFrame['layers'];
  view: FrameViewport;
  selectionBase: { frameIndex: number; aspectRatio: FrameViewport['aspectRatio'] };
  svg: string;
  pick: (id: string) => void;
  attach: (ctx: CanvasSelectionContext, svg: string) => void;
}) {
  return layers
    .filter((layer) => layer.opacity > 0 && layer.wipe > 0)
    .map((layer) => {
      const visibleElements = layer.elements.filter((e) => e.opacity > 0);
      const passthrough = isLayerPassthrough(layer, visibleElements.length > 0);
      return (
        <div
          key={layer.clipId}
          className={s.hitLayer}
          data-passthrough={passthrough || undefined}
          style={hitLayerStyle(layer, view)}
          onClick={(e) => {
            const targetEl = e.target instanceof HTMLElement ? e.target : undefined;
            const id = targetEl?.dataset.element;
            const label = targetEl?.dataset.elementLabel;
            pick(layer.clipId);
            attach(
              {
                ...selectionBase,
                clipId: layer.clipId,
                ...(id ? { elementId: id } : {}),
                ...(label ? { elementLabel: label } : {}),
              },
              svg,
            );
          }}
        >
          {visibleElements.map((element) => {
            const textPart = element.parts.find((part) => part.kind === 'text');
            const label = (textPart?.text.trim() || element.id).slice(0, 48);
            return (
              <div
                key={element.id}
                className={s.hit}
                data-element={element.id}
                data-element-label={label}
                title={`点击引用「${label}」给导演`}
                style={elementStyle(element, layer)}
              />
            );
          })}
        </div>
      );
    });
}
