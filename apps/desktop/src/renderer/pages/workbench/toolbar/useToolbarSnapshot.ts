import { useMemo } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { WorkView } from '../../../shared/model';

function findPreviewCard(snapshot: WorkbenchSnapshot, view: WorkView) {
  if (view.status !== 'preview' || !view.cardId) return undefined;
  const item = snapshot.session.messages
    .flatMap((m) => m.items)
    .find((i) => i.kind === 'modification' && i.card.cardId === view.cardId);
  return item?.kind === 'modification' ? item.card : undefined;
}

export type ToolbarSnapshot = Pick<
  WorkbenchSnapshot,
  | 'view'
  | 'course'
  | 'backgroundWorks'
  | 'undoCount'
  | 'redoCount'
  | 'capture'
  | 'captureInsertAtTick'
  | 'jobs'
  | 'snapshots'
  | 'projectsDirectory'
  | 'creativeGuides'
  | 'templates'
  | 'normalizeLoudness'
  | 'currentWorkHasCustomCover'
> & { readonly previewCard?: ReturnType<typeof findPreviewCard> };

/** 顶栏只关心当前试看卡；审阅版本和方案归属变化时仍需更新接受与退出操作。 */
export function useToolbarSnapshot(snapshot: WorkbenchSnapshot, view: WorkView): ToolbarSnapshot {
  const {
    course,
    backgroundWorks,
    undoCount,
    redoCount,
    capture,
    captureInsertAtTick,
    jobs,
    snapshots,
    projectsDirectory,
    creativeGuides,
    templates,
    normalizeLoudness,
    currentWorkHasCustomCover,
  } = snapshot;
  const previewCard = findPreviewCard(snapshot, view);
  return useMemo(
    () => ({
      view,
      course,
      backgroundWorks,
      undoCount,
      redoCount,
      capture,
      ...(captureInsertAtTick !== undefined && { captureInsertAtTick }),
      jobs,
      snapshots,
      projectsDirectory,
      creativeGuides,
      templates,
      normalizeLoudness,
      currentWorkHasCustomCover,
      previewCard,
    }),
    [
      view,
      course,
      backgroundWorks,
      undoCount,
      redoCount,
      capture,
      captureInsertAtTick,
      jobs,
      snapshots,
      projectsDirectory,
      creativeGuides,
      templates,
      normalizeLoudness,
      currentWorkHasCustomCover,
      previewCard,
    ],
  );
}
