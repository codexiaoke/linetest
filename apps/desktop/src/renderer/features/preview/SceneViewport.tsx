import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Film01Icon } from '@hugeicons/core-free-icons';
import { Icon } from '../../shared/ui';
import { RegionBoxSelector } from './RegionBoxSelector';
import { boxStyle, elementStyle } from './canvas-layout';
import type { ProjectedWork } from '@linetest/scene-runtime';
import type { CanvasSelectionContext } from '@linetest/contracts';
import { viewport, type ClipView } from '../../shared/model';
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
  interactive: boolean;
  inspect: boolean;
  onIssueCount: (count: number) => void;
  boxing: boolean;
  report: (e: unknown) => void;
  pick: (id: string) => void;
  attach: Attach;
  pause: () => void;
}
/** 成片始终在无脚本的沙箱 iframe 内按实际输出像素渲染，宿主命中区域和质检框位于另一个文档。 */
export function SceneViewport({
  work,
  preparation,
  frame,
  playing,
  clip,
  interactive,
  inspect,
  onIssueCount,
  boxing,
  report,
  pick,
  attach,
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
  const clipId = clip?.id;
  const { svg, issues, evaluated, failed, scene } = useSceneFrame(
    work,
    preparation?.scene,
    frame,
    playing,
    v,
    report,
  );
  useLayoutEffect(() => onIssueCount(issues.length), [onIssueCount, issues.length]);
  const inspectionStatus =
    preparation?.scene === null || failed ? '当前帧无法检查' : !scene ? '正在准备画面' : undefined;
  const ctx = { frameIndex: evaluated?.frameIndex ?? frame, aspectRatio: v.aspectRatio };
  const layer = evaluated?.layers.find((l) => l.clipId === clipId);
  const iframeKey = scene?.cacheKey ?? 'empty';
  const nextDoc = useMemo(() => sceneDocument(svg), [svg]);
  const isBlankWork = work.tracks.every((track) => track.clips.length === 0);
  return (
    <div className={s.pane}>
      <div ref={fit} className={s.fit}>
        <div
          className={s.stage}
          data-blank={isBlankWork || undefined}
          style={{ width: v.widthPx * scale, height: v.heightPx * scale }}
        >
          {isBlankWork ? (
            <div className={s.emptyStage} role="status">
              <span className={s.emptyStageIcon} aria-hidden="true">
                <Icon icon={Film01Icon} size={22} />
              </span>
              <strong>还没有画面内容</strong>
              <p>在右侧告诉 AI 导演你想做的视频，或从左侧导入视频与图片素材。</p>
            </div>
          ) : (
            <SceneBuffers key={iframeKey} doc={nextDoc} playing={playing} scale={scale} view={v} />
          )}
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
                      const targetEl = e.target instanceof HTMLElement ? e.target : undefined;
                      const id = targetEl?.dataset.element;
                      const label = targetEl?.dataset.elementLabel;
                      pick(l.clipId);
                      attach(
                        {
                          ...ctx,
                          clipId: l.clipId,
                          ...(id ? { elementId: id } : {}),
                          ...(label ? { elementLabel: label } : {}),
                        },
                        svg,
                      );
                    }}
                  >
                    {visibleElements.map((e) => {
                      const textPart = e.parts.find((part) => part.kind === 'text');
                      const label = (textPart?.text.trim() || e.id).slice(0, 48);
                      return (
                        <div
                          key={e.id}
                          className={s.hit}
                          data-element={e.id}
                          data-element-label={label}
                          title={`点击引用「${label}」给导演`}
                          style={elementStyle(e, l)}
                        />
                      );
                    })}
                  </div>
                );
              })}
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

type Slot = 0 | 1;
interface Buffers {
  front: Slot;
  docs: readonly [string, string];
  loading: boolean;
}

/**
 * 沙箱没有同源权限，不能从工作台改写子文档。始终只导航后台槽，前台留到新文档就绪。
 * 只保留一个在途导航，加载期间更新的播放头由最新 props 表示，不把中间帧排入队列。
 */
function SceneBuffers({
  doc,
  playing,
  scale,
  view,
}: {
  doc: string;
  playing: boolean;
  scale: number;
  view: ReturnType<typeof viewport>;
}) {
  const [buffers, setBuffers] = useState<Buffers>(() => ({
    front: 0,
    docs: [doc, ''],
    loading: false,
  }));
  const { front, docs, loading } = buffers;
  const back = front === 0 ? 1 : 0;
  useLayoutEffect(() => {
    if (loading || doc === docs[front]) return;
    if (docs[back] === doc) {
      setBuffers({ front: back, docs, loading: false });
      return;
    }
    setBuffers({ front, docs: back === 0 ? [doc, docs[1]] : [docs[0], doc], loading: true });
  }, [front, back, docs, loading, doc]);

  const raf = useRef<number | undefined>(undefined);
  const watchdog = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    return () => {
      window.clearTimeout(watchdog.current);
      if (raf.current !== undefined) window.cancelAnimationFrame(raf.current);
      raf.current = undefined;
    };
  }, [buffers]);

  function loaded(slot: Slot) {
    if (slot !== back || !loading || raf.current !== undefined) return;
    const commit = () => {
      setBuffers((current) =>
        current === buffers ? { front: back, docs, loading: false } : current,
      );
    };
    // 无位图的 HTML 播放帧在 load 时即可翻转。暂停检查及含图片、视频、画布的帧仍等待两次合成。
    const next = docs[slot];
    if (playing && next.includes('data-lt-scene="') && !/data:image\//i.test(next)) return commit();
    // 仅为已经加载、但合成回调被节流的文档兜底，不能超时翻到未就绪的空白文档。
    watchdog.current = window.setTimeout(commit, 220);
    raf.current = window.requestAnimationFrame(() => {
      raf.current = window.requestAnimationFrame(commit);
    });
  }

  return ([0, 1] as const).map((slot) => {
    if (!docs[slot]) return null;
    const isFront = front === slot;
    return (
      <iframe
        key={slot}
        title={isFront ? '成片预览' : '成片缓冲'}
        data-scene-canvas={isFront ? '' : undefined}
        aria-hidden={!isFront || undefined}
        sandbox=""
        tabIndex={-1}
        width={view.widthPx}
        height={view.heightPx}
        style={{ transform: 'scale(' + scale + ')', zIndex: isFront ? 1 : 0 }}
        srcDoc={docs[slot]}
        onLoad={() => loaded(slot)}
      />
    );
  });
}
