import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from 'react';
import Moveable from 'react-moveable';
import {
  evalFrame,
  inspectFrameLayout,
  renderFrameToHtml,
  type EvaluatedFrame,
  type ProjectedWork,
} from '@linetest/scene-runtime';
import type { CanvasSelectionContext, NormalizedRect, Transform } from '@linetest/contracts';
import { setTransform, viewport, type ClipView, type Send, type WorkView } from './workbench-model';
import { currentTransform, normalizedPoint, regionBetween, sceneDocument } from './scene-preview';
import { usePreparedScenes } from './usePreparedScenes';
import s from './Preview.module.css';

type Layer = EvaluatedFrame['layers'][number];
type Attach = (ctx: CanvasSelectionContext, svg: string) => void;
interface Props {
  work: ProjectedWork;
  timeline: WorkView['timeline'];
  frame: number;
  clip: ClipView | undefined;
  editable: boolean;
  interactive: boolean;
  inspect: boolean;
  boxing: boolean;
  send: Send;
  report: (e: unknown) => void;
  pick: (id: string) => void;
  attach: Attach;
  edit: (clipId: string, elementId: string | undefined) => void;
  pause: () => void;
}
function boxStyle(box: NormalizedRect): CSSProperties {
  return {
    left: 100 * box.x + '%',
    top: 100 * box.y + '%',
    width: 100 * box.width + '%',
    height: 100 * box.height + '%',
  };
}
function elementStyle(element: Layer['elements'][number], layer: Layer): CSSProperties {
  const b = { ...element.box };
  for (const e of layer.effects) {
    if (e.kind !== 'zoom') continue;
    b.x = e.center.x + (b.x - e.center.x) * e.scale;
    b.y = e.center.y + (b.y - e.center.y) * e.scale;
    b.width *= e.scale;
    b.height *= e.scale;
  }
  return {
    ...boxStyle({
      x: (b.x - layer.box.x) / layer.box.width,
      y: (b.y - layer.box.y) / layer.box.height,
      width: b.width / layer.box.width,
      height: b.height / layer.box.height,
    }),
    transform: 'rotate(' + (element.morph?.rotationDegrees ?? 0) + 'deg)',
  };
}
function RegionSelector({
  finish,
  pause,
}: {
  finish: (r: NormalizedRect) => void;
  pause: () => void;
}) {
  const origin = useRef<{ x: number; y: number } | null>(null),
    [region, setRegion] = useState<NormalizedRect>();
  const point = (e: PointerEvent<HTMLDivElement>) =>
    normalizedPoint(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
  const clear = () => {
    origin.current = null;
    setRegion(undefined);
  };
  return (
    <div
      className={s.selector}
      aria-label="拖动画面框选提问"
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        pause();
        origin.current = point(e);
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (origin.current) setRegion(regionBetween(origin.current, point(e)));
      }}
      onPointerCancel={clear}
      onLostPointerCapture={clear}
      onPointerUp={(e) => {
        const area = origin.current && regionBetween(origin.current, point(e));
        clear();
        if (area) finish(area);
      }}
    >
      {region && <i style={boxStyle(region)} />}
    </div>
  );
}

/** 成片始终在无脚本的沙箱 iframe 内按实际输出像素渲染，宿主命中区域和质检框位于另一个文档。 */
export function SceneCanvas({
  work,
  timeline,
  frame,
  clip,
  editable,
  interactive,
  inspect,
  boxing,
  send,
  report,
  pick,
  attach,
  edit,
  pause,
}: Props) {
  const preparation = usePreparedScenes(work, timeline, report),
    scene = preparation?.scene,
    v = useMemo(() => viewport(work.aspectRatio), [work.aspectRatio]);
  const fit = useRef<HTMLDivElement>(null),
    [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = fit.current;
    if (!el) return;
    const update = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const scale = Math.min(size.w / v.widthPx, size.h / v.heightPx);
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [draft, setDraft] = useState<Transform | null>(null);
  const gesture = useRef<{ initial: Transform; last: Transform } | null>(null);
  const clipId = clip?.id;
  const result = useMemo(() => {
    if (!scene) return;
    try {
      const prepared =
        draft && clipId
          ? {
              ...scene,
              clips: scene.clips.map((c) =>
                c.id !== clipId
                  ? c
                  : v.aspectRatio === '9:16'
                    ? { ...c, aspectOverrides: { ...c.aspectOverrides, '9:16': draft } }
                    : { ...c, transform: draft },
              ),
            }
          : scene;
      const evaluated = evalFrame(prepared, frame, v);
      return {
        evaluated,
        svg: renderFrameToHtml(evaluated),
        issues: inspectFrameLayout(evaluated),
      };
    } catch (e) {
      return { error: e };
    }
  }, [scene, draft, clipId, frame, v]);
  useEffect(() => {
    if (result && 'error' in result) report(result.error);
  }, [result, report]);
  const svg = result?.svg ?? '',
    issues = result?.issues ?? [];
  const canMove =
    interactive && editable && !boxing && clip && !clip.locks.locked && target && scene;
  const start = () => {
    if (!clip) return;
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
    gesture.current = null;
    if (moved && g && clip) await send(setTransform(clip.id, v.aspectRatio, g.last));
    setDraft(null);
  };
  const ctx = { frameIndex: frame, aspectRatio: v.aspectRatio };
  const layer = result?.evaluated?.layers.find((l) => l.clipId === clipId);
  const movable = useRef<Moveable>(null);
  useLayoutEffect(() => {
    movable.current?.updateRect();
  }, [size, layer, target]);
  return (
    <div className={s.pane}>
      <div ref={fit} className={s.fit}>
        <div className={s.stage} style={{ width: v.widthPx * scale, height: v.heightPx * scale }}>
          <iframe
            key={scene?.cacheKey ?? 'empty'}
            title="成片预览"
            data-scene-canvas=""
            sandbox=""
            tabIndex={-1}
            width={v.widthPx}
            height={v.heightPx}
            style={{ transform: 'scale(' + scale + ')' }}
            srcDoc={sceneDocument(svg)}
          />
          {interactive &&
            !boxing &&
            result?.evaluated?.layers
              .filter((l) => l.opacity > 0 && l.wipe > 0)
              .map((l) => {
                const p = l.box;
                const right = (l.wipe * v.widthPx - (p.x + l.offsetX)) / p.width;
                return (
                  <div
                    key={l.clipId}
                    ref={l.clipId === clipId ? setTarget : undefined}
                    className={s.hitLayer}
                    style={{
                      ...boxStyle({
                        x: (p.x + l.offsetX) / v.widthPx,
                        y: p.y / v.heightPx,
                        width: p.width / v.widthPx,
                        height: p.height / v.heightPx,
                      }),
                      transform: 'rotate(' + l.rotationDegrees + 'deg)',
                      ...(l.wipe < 1
                        ? { clipPath: 'inset(0 ' + Math.max(0, (1 - right) * 100) + '% 0 0)' }
                        : {}),
                    }}
                    onClick={(e) => {
                      const id =
                        e.target instanceof HTMLElement ? e.target.dataset.element : undefined;
                      pick(l.clipId);
                      attach({ ...ctx, clipId: l.clipId, ...(id ? { elementId: id } : {}) }, svg);
                    }}
                    onDoubleClick={(e) => {
                      if (editable)
                        edit(
                          l.clipId,
                          e.target instanceof HTMLElement ? e.target.dataset.element : undefined,
                        );
                    }}
                  >
                    {l.elements
                      .filter((e) => e.opacity > 0)
                      .map((e) => (
                        <div
                          key={e.id}
                          className={s.hit}
                          data-element={e.id}
                          style={elementStyle(e, l)}
                        />
                      ))}
                  </div>
                );
              })}
          {canMove && layer && (
            <Moveable
              ref={movable}
              target={target}
              draggable
              resizable
              rotatable
              rotationPosition={
                size.w - v.widthPx * scale > size.h - v.heightPx * scale ? 'right' : 'top'
              }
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
          )}
          {inspect &&
            issues.map(
              (issue, i) =>
                issue.region && (
                  <i
                    className={s.issue}
                    title={issue.message}
                    key={i}
                    style={boxStyle(issue.region)}
                  />
                ),
            )}
          {interactive && boxing && svg && (
            <RegionSelector
              pause={pause}
              finish={(region) =>
                attach({ ...ctx, ...(layer ? { clipId: layer.clipId } : {}), region }, svg)
              }
            />
          )}
        </div>
      </div>
      <details className={s.inspection}>
        <summary>
          排版问题 <b>{result?.issues ? issues.length : '…'}</b>
        </summary>
        {issues.length ? (
          issues.map((issue, i) => (
            <p key={i}>
              {issue.elementIds.join('、')} · {issue.message}
            </p>
          ))
        ) : (
          <p>
            {preparation?.scene === null || (result && 'error' in result)
              ? '当前帧无法检查'
              : scene
                ? '当前帧未发现排版问题'
                : '正在准备画面'}
          </p>
        )}
      </details>
    </div>
  );
}
