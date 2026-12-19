import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Film01Icon } from '@hugeicons/core-free-icons';
import { renderFrameToHtml } from '@linetest/scene-runtime';
import type { CanvasSelectionContext } from '@linetest/contracts';
import type {
  EvaluatedFrame,
  FrameViewport,
  LayoutIssue,
  ProjectedWork,
} from '@linetest/scene-runtime';
import { viewport, type ClipView } from '../../shared/model';
import { Icon } from '../../shared/ui';
import type { usePreparedScenes } from './hooks/usePreparedScenes';
import { boxStyle } from './ui/canvas-layout';
import { RegionBoxSelector } from './ui/RegionBoxSelector';
import { SceneBuffers } from './ui/SceneBuffers';
import { SceneHitLayers } from './ui/SceneHitLayers';
import { useSceneFrame } from './useSceneFrame';
import s from './PreviewMonitor.module.css';

type Attach = (ctx: CanvasSelectionContext, svg: string) => void;

interface Props {
  work: ProjectedWork;
  preparation: ReturnType<typeof usePreparedScenes>;
  frame: number;
  playing: boolean;
  scrubbing?: boolean;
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

function useContainerSize(view: FrameViewport, playing: boolean, scrubbing: boolean | undefined) {
  const fit = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = fit.current;
    if (!el) return;
    const update = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const scale = Math.min(size.w / view.widthPx, size.h / view.heightPx);
  const realtime = playing || Boolean(scrubbing);
  // 按 CSS 尺寸光栅化，实时最多处理四分之一像素，避免大窗口编码挤占下一帧。
  const surfaceScale = realtime ? Math.max(0.25, Math.min(scale, 0.5)) : 1;
  return { fit, scale, realtime, surfaceScale };
}

function InspectionAside({
  issues,
  status,
}: {
  issues: readonly LayoutIssue[];
  status: string | undefined;
}) {
  if (!issues.length && !status) return null;
  return (
    <aside className={s.inspection} aria-label="排版检查明细">
      {issues.map((issue, i) => (
        <p key={i}>
          {issue.elementIds.join('、')} · {issue.message}
        </p>
      ))}
      {status && <p>{status}</p>}
    </aside>
  );
}

function EmptyStageNotice() {
  return (
    <div className={s.emptyStage} role="status">
      <span className={s.emptyStageIcon} aria-hidden="true">
        <Icon icon={Film01Icon} size={22} />
      </span>
      <strong>还没有画面内容</strong>
      <p>在右侧告诉 AI 导演你想做的视频，或从左侧导入视频与图片素材。</p>
    </div>
  );
}

function IssueOverlays({ issues }: { issues: readonly LayoutIssue[] }) {
  return issues.map(
    (issue, i) =>
      issue.region && (
        <i className={s.issue} title={issue.message} key={i} style={boxStyle(issue.region)} />
      ),
  );
}

function resolveInspectionStatus(
  preparedScene: ReturnType<typeof usePreparedScenes>,
  failed: boolean,
  hasActiveScene: boolean,
): string | undefined {
  if (preparedScene?.scene === null || failed) return '当前帧无法检查';
  if (!hasActiveScene) return '正在准备画面';
  return undefined;
}

function StageOverlays({
  interactive,
  boxing,
  inspect,
  evaluated,
  issues,
  svg,
  view,
  selectionBase,
  activeClipId,
  pick,
  attach,
  pause,
}: {
  interactive: boolean;
  boxing: boolean;
  inspect: boolean;
  evaluated: EvaluatedFrame | undefined;
  issues: readonly LayoutIssue[];
  svg: string;
  view: FrameViewport;
  selectionBase: { frameIndex: number; aspectRatio: FrameViewport['aspectRatio'] };
  activeClipId: string | undefined;
  pick: (id: string) => void;
  attach: Attach;
  pause: () => void;
}) {
  return (
    <>
      {interactive && !boxing && evaluated && (
        <SceneHitLayers
          layers={evaluated.layers}
          view={view}
          selectionBase={selectionBase}
          svg={svg}
          pick={pick}
          attach={attach}
        />
      )}
      {inspect && <IssueOverlays issues={issues} />}
      {interactive && boxing && svg && (
        <RegionBoxSelector
          pause={pause}
          finish={(region) =>
            attach(
              { ...selectionBase, ...(activeClipId ? { clipId: activeClipId } : {}), region },
              svg,
            )
          }
        />
      )}
    </>
  );
}

/** 自定义内容与合成帧始终留在无脚本沙箱内。纯视频顺播只接收已解码像素，禁止插入文档。 */
export function SceneViewport({
  work,
  preparation,
  frame,
  playing,
  scrubbing,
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
  const { fit, scale, realtime, surfaceScale } = useContainerSize(v, playing, scrubbing);
  const { svg, canvas, issues, evaluated, failed, scene, faces } = useSceneFrame({
    work,
    scene: preparation?.scene,
    playhead: frame,
    playing,
    surfaceScale,
    viewport: v,
    report,
  });
  const screen = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (canvas) screen.current?.getContext('2d')?.drawImage(canvas, 0, 0);
  }, [canvas, evaluated]);
  // 点选时才从已显示帧生成引用图，不能让下一个解码帧覆盖用户选中的内容。
  const attachDisplayed: Attach = (selection, source) => {
    const media = evaluated?.layers[0]?.media;
    if (!canvas || !screen.current || !evaluated || !media) return attach(selection, source);
    const image = screen.current.toDataURL('image/jpeg', 0.86);
    attach(
      selection,
      renderFrameToHtml(evaluated, { [media.assetId]: { [media.sourceFrame]: image } }),
    );
  };
  useLayoutEffect(() => onIssueCount(issues.length), [onIssueCount, issues.length]);
  const inspectionStatus = resolveInspectionStatus(preparation, failed, Boolean(scene));
  const selectionBase = { frameIndex: evaluated?.frameIndex ?? frame, aspectRatio: v.aspectRatio };
  const activeLayer = evaluated?.layers.find((l) => l.clipId === clip?.id);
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
            <EmptyStageNotice />
          ) : canvas ? (
            <canvas
              ref={screen}
              data-scene-canvas=""
              data-source-frame={evaluated?.layers[0]?.media?.sourceFrame}
              width={canvas.width}
              height={canvas.height}
              aria-label="成片预览"
              className={s.playback}
            />
          ) : (
            <SceneBuffers
              key={scene?.cacheKey ?? 'empty'}
              doc={svg}
              faces={faces}
              playing={realtime}
              scale={scale}
              view={v}
            />
          )}
          <StageOverlays
            interactive={interactive}
            boxing={boxing}
            inspect={inspect}
            evaluated={evaluated}
            issues={issues}
            svg={svg}
            view={v}
            selectionBase={selectionBase}
            activeClipId={activeLayer?.clipId}
            pick={pick}
            attach={attachDisplayed}
            pause={pause}
          />
        </div>
      </div>
      {inspect && <InspectionAside issues={issues} status={inspectionStatus} />}
    </div>
  );
}
