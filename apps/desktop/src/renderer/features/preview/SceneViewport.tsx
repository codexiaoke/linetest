import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CanvasManipulator } from './CanvasManipulator';
import { RegionBoxSelector } from './RegionBoxSelector';
import { boxStyle, elementStyle } from './canvas-layout';
import type { ProjectedWork } from '@linetest/scene-runtime';
import type { CanvasSelectionContext, Transform } from '@linetest/contracts';
import { viewport, type ClipView, type Send } from '../../shared/model';
import { useSceneFrame } from './useSceneFrame';
import { sceneDocument } from './scene-document';
import type { usePreparedScenes } from './usePreparedScenes';
import s from './PreviewMonitor.module.css';

type Attach = (ctx: CanvasSelectionContext, svg: string) => void;
interface Props {
  work: ProjectedWork;
  preparation: ReturnType<typeof usePreparedScenes>;
  frame: number;
  playing: boolean;
  clip: ClipView | undefined;
  editable: boolean;
  interactive: boolean;
  inspect: boolean;
  onIssueCount: (count: number) => void;
  boxing: boolean;
  send: Send;
  report: (e: unknown) => void;
  pick: (id: string) => void;
  attach: Attach;
  edit: (clipId: string, elementId: string | undefined) => void;
  pause: () => void;
}
/** 成片始终在无脚本的沙箱 iframe 内按实际输出像素渲染，宿主命中区域和质检框位于另一个文档。 */
export function SceneViewport({
  work,
  preparation,
  frame,
  playing,
  clip,
  editable,
  interactive,
  inspect,
  onIssueCount,
  boxing,
  send,
  report,
  pick,
  attach,
  edit,
  pause,
}: Props) {
  const v = useMemo(() => viewport(work.aspectRatio), [work.aspectRatio]);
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
  const clipId = clip?.id;
  const { svg, issues, evaluated, failed, scene } = useSceneFrame(
    work,
    preparation?.scene,
    frame,
    playing,
    v,
    draft,
    clipId,
    report,
  );
  useLayoutEffect(() => onIssueCount(issues.length), [onIssueCount, issues.length]);
  const inspectionStatus =
    preparation?.scene === null || failed ? '当前帧无法检查' : !scene ? '正在准备画面' : undefined;
  const canMove =
    interactive && editable && !boxing && clip && !clip.locks.locked && target && scene;
  const ctx = { frameIndex: evaluated?.frameIndex ?? frame, aspectRatio: v.aspectRatio };
  const layer = evaluated?.layers.find((l) => l.clipId === clipId);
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
            evaluated?.layers
              .filter((l) => l.opacity > 0 && l.wipe > 0)
              .map((l) => {
                const p = l.box;
                const right = (l.wipe * v.widthPx - (p.x + l.offsetX)) / p.width;
                const isSubtitle = l.kind === 'narration' || l.trackKind === 'cue';
                const visibleElements = l.elements.filter((e) => e.opacity > 0);
                // 字幕及非主画的无背景图层透传空白区域点击，避免全屏外框遮挡底层元素。
                const passthrough =
                  isSubtitle || (l.trackKind !== 'main' && !l.media && visibleElements.length > 0);
                return (
                  <div
                    key={l.clipId}
                    ref={l.clipId === clipId && !isSubtitle ? setTarget : undefined}
                    className={s.hitLayer}
                    data-passthrough={passthrough || undefined}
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
                    {visibleElements.map((e, index) => (
                      <div
                        key={e.id}
                        ref={
                          l.clipId === clipId && isSubtitle && index === 0 ? setTarget : undefined
                        }
                        className={s.hit}
                        data-element={e.id}
                        style={elementStyle(e, l)}
                      />
                    ))}
                  </div>
                );
              })}
          {canMove && layer && (
            <CanvasManipulator
              key={clip.id}
              clip={clip}
              target={target}
              layer={layer}
              isSubtitle={layer.kind === 'narration' || layer.trackKind === 'cue'}
              size={size}
              v={v}
              scale={scale}
              send={send}
              setDraft={setDraft}
              pause={pause}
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
            <RegionBoxSelector
              pause={pause}
              finish={(region) =>
                attach({ ...ctx, ...(layer ? { clipId: layer.clipId } : {}), region }, svg)
              }
            />
          )}
        </div>
      </div>
      {inspect && (issues.length > 0 || inspectionStatus) && (
        <aside className={s.inspection} aria-label="排版检查明细">
          {issues.map((issue, i) => (
            <p key={i}>
              {issue.elementIds.join('、')} · {issue.message}
            </p>
          ))}
          {inspectionStatus && <p>{inspectionStatus}</p>}
        </aside>
      )}
    </div>
  );
}
