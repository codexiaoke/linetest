import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  const iframeKey = scene?.cacheKey ?? 'empty';
  const nextDoc = useMemo(() => sceneDocument(svg), [svg]);
  // 双缓冲沙箱 iframe：新帧始终写入背后的后台 iframe，待 onLoad 且双 rAF 完成位图解码与合成后再原子翻转 zIndex，彻底消除逐帧换 srcDoc 引发的闪烁。
  const [buffers, setBuffers] = useState<{
    key: string;
    front: 0 | 1;
    docs: readonly [string, string];
  }>(() => ({ key: iframeKey, front: 0, docs: [nextDoc, ''] }));
  const buffersRef = useRef(buffers);
  buffersRef.current = buffers;
  const loadingSlot = useRef<0 | 1 | null>(null);
  const queued = useRef<string | null>(null);
  const watchdog = useRef<number | undefined>(undefined);
  const raf1 = useRef<number | undefined>(undefined);
  const raf2 = useRef<number | undefined>(undefined);

  const clearTimers = useCallback(() => {
    window.clearTimeout(watchdog.current);
    if (raf1.current !== undefined) window.cancelAnimationFrame(raf1.current);
    if (raf2.current !== undefined) window.cancelAnimationFrame(raf2.current);
    raf1.current = undefined;
    raf2.current = undefined;
  }, []);

  const startBackLoad = useCallback(
    (keyForLoad: string, doc: string, currentFront: 0 | 1) => {
      const back: 0 | 1 = currentFront === 0 ? 1 : 0;
      if (buffersRef.current.key === keyForLoad && buffersRef.current.docs[back] === doc) {
        clearTimers();
        loadingSlot.current = null;
        queued.current = null;
        setBuffers((prev) => (prev.key === keyForLoad ? { ...prev, front: back } : prev));
        return;
      }
      loadingSlot.current = back;
      queued.current = null;
      setBuffers((prev) => {
        if (prev.key !== keyForLoad) return { key: keyForLoad, front: 0, docs: [doc, ''] };
        const docs: [string, string] = [prev.docs[0], prev.docs[1]];
        docs[back] = doc;
        return { ...prev, docs };
      });
      clearTimers();
      watchdog.current = window.setTimeout(() => {
        if (loadingSlot.current !== back) return;
        loadingSlot.current = null;
        setBuffers((prev) => (prev.key === keyForLoad ? { ...prev, front: back } : prev));
        const latest = queued.current;
        queued.current = null;
        if (latest !== null && latest !== doc) startBackLoad(keyForLoad, latest, back);
      }, 220);
    },
    [clearTimers],
  );

  useLayoutEffect(() => {
    const current = buffersRef.current;
    if (current.key !== iframeKey) {
      clearTimers();
      loadingSlot.current = null;
      queued.current = null;
      setBuffers({ key: iframeKey, front: 0, docs: [nextDoc, ''] });
      return;
    }
    if (current.docs[current.front] === nextDoc && loadingSlot.current === null) return;
    if (loadingSlot.current !== null) {
      queued.current = nextDoc;
      return;
    }
    startBackLoad(iframeKey, nextDoc, current.front);
  }, [iframeKey, nextDoc, clearTimers, startBackLoad]);

  useEffect(() => clearTimers, [clearTimers]);

  const handleSlotLoad = useCallback(
    (slot: 0 | 1) => {
      if (loadingSlot.current !== slot) return;
      clearTimers();
      // 给 Chromium 合成器两次提交机会，确保内嵌 3D / Canvas / 视频位图完全解码后再翻到前景。
      raf1.current = window.requestAnimationFrame(() => {
        raf1.current = undefined;
        raf2.current = window.requestAnimationFrame(() => {
          raf2.current = undefined;
          if (loadingSlot.current !== slot) return;
          loadingSlot.current = null;
          setBuffers((prev) => (prev.key === iframeKey ? { ...prev, front: slot } : prev));
          const latest = queued.current;
          queued.current = null;
          if (latest !== null && latest !== buffersRef.current.docs[slot]) {
            startBackLoad(iframeKey, latest, slot);
          }
        });
      });
    },
    [clearTimers, iframeKey, startBackLoad],
  );

  const activeBuffers =
    buffers.key === iframeKey
      ? buffers
      : { key: iframeKey, front: 0 as const, docs: [nextDoc, ''] };
  return (
    <div className={s.pane}>
      <div ref={fit} className={s.fit}>
        <div className={s.stage} style={{ width: v.widthPx * scale, height: v.heightPx * scale }}>
          {([0, 1] as const).map((slot) => {
            const doc = activeBuffers.docs[slot];
            const isFront = activeBuffers.front === slot;
            if (!isFront && !doc) return null;
            return (
              <iframe
                key={`${iframeKey}-${slot}`}
                title={isFront ? '成片预览' : '成片缓冲'}
                data-scene-canvas={isFront ? '' : undefined}
                aria-hidden={!isFront || undefined}
                sandbox=""
                tabIndex={-1}
                width={v.widthPx}
                height={v.heightPx}
                style={{ transform: 'scale(' + scale + ')', zIndex: isFront ? 1 : 0 }}
                srcDoc={doc}
                onLoad={() => handleSlotLoad(slot)}
              />
            );
          })}
          {interactive &&
            !boxing &&
            evaluated?.layers
              .filter((l) => l.opacity > 0 && l.wipe > 0)
              .map((l) => {
                const p = l.box;
                const wipe = l.wipeRect;
                const clipPath = wipe
                  ? (() => {
                      const left = Math.max(0, (wipe.x - (p.x + l.offsetX)) / p.width);
                      const top = Math.max(0, (wipe.y - (p.y + l.offsetY)) / p.height);
                      const right = Math.max(
                        0,
                        1 - (wipe.x + wipe.width - (p.x + l.offsetX)) / p.width,
                      );
                      const bottom = Math.max(
                        0,
                        1 - (wipe.y + wipe.height - (p.y + l.offsetY)) / p.height,
                      );
                      return `inset(${top * 100}% ${right * 100}% ${bottom * 100}% ${left * 100}%)`;
                    })()
                  : l.wipe < 1
                    ? 'inset(0 ' +
                      Math.max(0, (1 - (l.wipe * v.widthPx - (p.x + l.offsetX)) / p.width) * 100) +
                      '% 0 0)'
                    : undefined;
                const isSubtitle = l.kind === 'narration' || l.trackKind === 'cue';
                const visibleElements = l.elements.filter((e) => e.opacity > 0);
                // 字幕及非主画的无背景图层透传空白区域点击，避免全屏外框遮挡底层元素。
                const passthrough =
                  isSubtitle ||
                  (l.trackKind !== 'main' && !l.media && !l.surface && visibleElements.length > 0);
                return (
                  <div
                    key={l.clipId}
                    ref={l.clipId === clipId && !isSubtitle ? setTarget : undefined}
                    className={s.hitLayer}
                    data-passthrough={passthrough || undefined}
                    style={{
                      ...boxStyle({
                        x: (p.x + l.offsetX) / v.widthPx,
                        y: (p.y + l.offsetY) / v.heightPx,
                        width: p.width / v.widthPx,
                        height: p.height / v.heightPx,
                      }),
                      transform:
                        'rotate(' +
                        l.rotationDegrees +
                        'deg)' +
                        (l.transitionScale !== 1 ? ' scale(' + l.transitionScale + ')' : ''),
                      ...(clipPath ? { clipPath } : {}),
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
