import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Film01Icon } from '@hugeicons/core-free-icons';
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
import { sceneDocument } from './scene-document';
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

function useContainerSize() {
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
  return { fit, size };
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
  const { fit, size } = useContainerSize();
  const scale = Math.min(size.w / v.widthPx, size.h / v.heightPx);
  const { svg, issues, evaluated, failed, scene } = useSceneFrame({
    work,
    scene: preparation?.scene,
    playhead: frame,
    playing,
    viewport: v,
    report,
  });
  useLayoutEffect(() => onIssueCount(issues.length), [onIssueCount, issues.length]);
  const inspectionStatus = resolveInspectionStatus(preparation, failed, Boolean(scene));
  const selectionBase = { frameIndex: evaluated?.frameIndex ?? frame, aspectRatio: v.aspectRatio };
  const activeLayer = evaluated?.layers.find((l) => l.clipId === clip?.id);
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
            <EmptyStageNotice />
          ) : (
            <SceneBuffers
              key={scene?.cacheKey ?? 'empty'}
              doc={nextDoc}
              playing={playing}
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
            attach={attach}
            pause={pause}
          />
        </div>
      </div>
      {inspect && <InspectionAside issues={issues} status={inspectionStatus} />}
    </div>
  );
}
