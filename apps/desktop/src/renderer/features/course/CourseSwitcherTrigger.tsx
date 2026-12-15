import { useState } from 'react';
import { ArrowDown01Icon } from '@hugeicons/core-free-icons';
import type { CourseSnapshot, WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../shared/model';
import { Button, Icon } from '../../shared/ui';
import { CourseManagerDialog } from './CourseManagerDialog';
import { CourseProvenancePanel } from './CourseProvenancePanel';
import { CreateEpisodeDialog } from './CreateEpisodeDialog';
import sw from './CourseSwitcher.module.css';

/**
 * 顶栏紧凑课程切换入口：零占用主编辑区纵向高度，点击后在弹框中集中切换课节、同步模板与扫描出处。
 */
export function CourseSwitcherTrigger({
  course,
  currentTitle,
  backgroundWorks = [],
  send,
  previewing = false,
}: {
  course: CourseSnapshot;
  currentTitle: string;
  backgroundWorks?: WorkbenchSnapshot['backgroundWorks'];
  send: Send;
  previewing?: boolean;
}) {
  const [modal, setModal] = useState<'manager' | 'episode' | 'provenance' | null>(null);
  const episodes = course.episodes.toSorted((a, b) => a.order - b.order);
  const activeIndex = episodes.findIndex((ep) => ep.episodeId === course.activeEpisodeId);
  const activeEpisode = activeIndex >= 0 ? episodes[activeIndex] : undefined;
  const reviewTotal = episodes.reduce((sum, ep) => sum + ep.needsReviewCount, 0);
  const alertCount = Math.max(reviewTotal, course.staleHits.length);
  const courseTitle = course.course.metadata.title;
  const displayTitle = activeEpisode?.title ?? currentTitle;
  const indexBadge =
    episodes.length > 0 && activeIndex >= 0
      ? ` ${activeIndex + 1}/${episodes.length}`
      : ` (${episodes.length})`;

  return (
    <>
      <Button
        size="xs"
        className={sw.switcherTrigger}
        aria-label="切换课节与课程管理"
        aria-haspopup="dialog"
        aria-expanded={modal !== null}
        title={`${courseTitle} · ${displayTitle}（点击打开课程与课节管理）`}
        onClick={() => setModal('manager')}
      >
        <span className={sw.switcherCourse}>
          {courseTitle}
          {indexBadge}
        </span>
        <span className={sw.switcherSep} aria-hidden="true">
          /
        </span>
        <strong className={sw.switcherEpisode}>{displayTitle}</strong>
        {alertCount > 0 && (
          <span className={sw.switcherAlert} title={`${alertCount} 处待核对或出处已变更`}>
            <i aria-hidden="true" />
            {alertCount}
          </span>
        )}
        <Icon icon={ArrowDown01Icon} size={12} />
      </Button>

      {modal === 'manager' && (
        <CourseManagerDialog
          course={course}
          episodes={episodes}
          backgroundWorks={backgroundWorks}
          send={send}
          previewing={previewing}
          onOpenEpisode={() => setModal('episode')}
          onOpenProvenance={() => setModal('provenance')}
          onClose={() => setModal(null)}
        />
      )}
      {modal === 'episode' && <CreateEpisodeDialog send={send} close={() => setModal(null)} />}
      {modal === 'provenance' && (
        <CourseProvenancePanel course={course} send={send} close={() => setModal(null)} />
      )}
    </>
  );
}
