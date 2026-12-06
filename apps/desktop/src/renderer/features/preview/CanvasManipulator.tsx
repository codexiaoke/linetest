import { useLayoutEffect, useEffect, useRef } from 'react';
import Moveable from 'react-moveable';
import type { Transform } from '@linetest/contracts';
import { type Send, type ClipView, setTransform } from '../../shared/model';
import type { FrameViewport, EvaluatedFrame } from '@linetest/scene-runtime';
import { currentTransform } from './scene-document';

/** 仅在可编辑且未锁定的选中图层上挂载，移动过程预览草稿，松手提交一次。 */
export function CanvasManipulator({
  clip,
  layer,
  target,
  isSubtitle = false,
  size,
  v,
  scale,
  send,
  setDraft,
  pause,
}: {
  clip: ClipView;
  layer: EvaluatedFrame['layers'][number];
  target: HTMLDivElement;
  isSubtitle?: boolean;
  size: { w: number; h: number };
  v: FrameViewport;
  scale: number;
  send: Send;
  setDraft: (value: Transform | null) => void;
  pause: () => void;
}) {
  const gesture = useRef<{ initial: Transform; last: Transform } | null>(null);
  // 中途换片段、锁定或进入框选时卸载控制柄，同时清理尚未提交的拖动草稿。
  useEffect(
    () => () => {
      gesture.current = null;
      setDraft(null);
    },
    [setDraft],
  );
  const start = () => {
    pause();
    const initial = currentTransform(clip, v.aspectRatio);
    gesture.current = { initial, last: initial };
  };
  const update = (patch: Partial<Transform>) => {
    const g = gesture.current;
    if (g) {
      g.last = { ...g.initial, ...patch };
      setDraft(g.last);
    }
  };
  // 手势内只更新临时几何；松手后提交一次，宿主拒绝或完成时均清除临时变换。
  const end = async (moved: boolean) => {
    const g = gesture.current;
    if (moved && g) await send(setTransform(clip.id, v.aspectRatio, g.last));
    if (gesture.current === g) {
      gesture.current = null;
      setDraft(null);
    }
  };
  const movable = useRef<Moveable>(null);
  useLayoutEffect(() => {
    movable.current?.updateRect();
  }, [size, layer, target]);
  return (
    <Moveable
      ref={movable}
      target={target}
      draggable
      resizable={!isSubtitle}
      rotatable
      rotationPosition={size.w - v.widthPx * scale > size.h - v.heightPx * scale ? 'right' : 'top'}
      origin={false}
      keepRatio={false}
      preventClickEventOnDrag
      renderDirections={['nw', 'ne', 'sw', 'se']}
      onDragStart={() => start()}
      onDrag={(e) => {
        const g = gesture.current;
        if (g)
          update({
            x: g.initial.x + (e.beforeDist[0] ?? 0) / (v.widthPx * scale),
            y: g.initial.y + (e.beforeDist[1] ?? 0) / (v.heightPx * scale),
          });
      }}
      onDragEnd={(e) => void end(e.isDrag)}
      onResizeStart={(e) => {
        start();
        e.setOrigin(['50%', '50%']);
      }}
      onResize={(e) => {
        const g = gesture.current;
        if (g)
          update({
            width: Math.max(1, e.width) / (v.widthPx * scale),
            height: Math.max(1, e.height) / (v.heightPx * scale),
            x: g.initial.x + (e.drag.beforeDist[0] ?? 0) / (v.widthPx * scale),
            y: g.initial.y + (e.drag.beforeDist[1] ?? 0) / (v.heightPx * scale),
          });
      }}
      onResizeEnd={(e) => void end(e.isDrag)}
      onRotateStart={(e) => {
        start();
        e.set(currentTransform(clip, v.aspectRatio).rotationDegrees);
      }}
      onRotate={(e) => update({ rotationDegrees: e.beforeRotate })}
      onRotateEnd={(e) => void end(e.isDrag)}
    />
  );
}
