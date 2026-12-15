import { useState } from 'react';
import { ArrowLeft01Icon, Layers01Icon, PlusSignIcon } from '@hugeicons/core-free-icons';
import type { CourseSnapshot, WorkbenchSnapshot } from '@linetest/contracts';
import { timecode, type Send } from '../../shared/model';
import { Button, Icon } from '../../shared/ui';
import { CourseEpisodeList } from './CourseEpisodeList';
import { CourseProvenancePanel } from './CourseProvenancePanel';
import { CreateEpisodeDialog } from './CreateEpisodeDialog';
import ov from './CourseOverview.module.css';
import s from './CourseWorkspace.module.css';

function CourseSummary({ episodes }: { episodes: CourseSnapshot['episodes'] }) {
  let durationTicks = 0;
  let needsReviewCount = 0;
  let unconfirmedLicenseCount = 0;
  for (const episode of episodes) {
    if (!episode.exists) continue;
    durationTicks += episode.durationTicks;
    needsReviewCount += episode.needsReviewCount;
    unconfirmedLicenseCount += episode.unconfirmedLicenseCount;
  }
  return (
    <ul className={ov.summary} aria-label="课程统计">
      <li>共 {episodes.length} 集</li>
      <li>
        总时长 <span className={ov.timecode}>{timecode(durationTicks).split('.')[0]}</span>
      </li>
      <li className={needsReviewCount > 0 ? ov.review : undefined}>{needsReviewCount} 待核对</li>
      <li className={unconfirmedLicenseCount > 0 ? ov.license : undefined}>
        {unconfirmedLicenseCount} 项授权未确认
      </li>
    </ul>
  );
}

function CourseHeaderActions({
  overview,
  createLabel,
  activeEpisodeId,
  previewing,
  send,
  onOpenCreate,
  onOpenProvenance,
  onCloseCourse,
}: {
  overview: boolean;
  createLabel: string;
  activeEpisodeId: string | null;
  previewing: boolean;
  send: Send;
  onOpenCreate: () => void;
  onOpenProvenance: () => void;
  onCloseCourse: () => void;
}) {
  const canManageStyle = activeEpisodeId !== null && !previewing;
  return (
    <div className={overview ? ov.actions : s.actions}>
      <Button variant={overview ? 'primary' : 'subtle'} onClick={onOpenCreate}>
        {overview && <Icon icon={PlusSignIcon} size={16} />}
        {createLabel}
      </Button>
      {!overview && (
        <>
          <Button
            disabled={!canManageStyle}
            title="用当前课节风格更新课程模板"
            onClick={() => {
              if (canManageStyle)
                void send({ type: 'save_course_style_template', episodeId: activeEpisodeId });
            }}
          >
            存为课程模板
          </Button>
          <Button
            disabled={!canManageStyle}
            title="将课程模板应用到当前课节"
            onClick={() => {
              if (canManageStyle)
                void send({ type: 'apply_course_style', episodeId: activeEpisodeId });
            }}
          >
            同步模板
          </Button>
        </>
      )}
      <Button aria-haspopup="dialog" title="查看和扫描课程出处" onClick={onOpenProvenance}>
        扫出处
      </Button>
      <Button onClick={onCloseCourse}>关闭课程</Button>
    </div>
  );
}

function CourseEmptyState({
  overview,
  createLabel,
  onOpenCreate,
}: {
  overview: boolean;
  createLabel: string;
  onOpenCreate: () => void;
}) {
  if (!overview) return <p className={s.empty}>暂无课节</p>;
  return (
    <div className={ov.emptyGallery}>
      <span className={ov.emptyIcon} aria-hidden="true">
        <Icon icon={Layers01Icon} size={22} />
      </span>
      <p>暂无课节</p>
      <Button variant="primary" onClick={onOpenCreate}>
        <Icon icon={PlusSignIcon} size={16} />
        {createLabel}
      </Button>
    </div>
  );
}

function CourseHeaderCopy({ course, overview }: { course: CourseSnapshot; overview: boolean }) {
  const { title, description } = course.course.metadata;
  const Heading = overview ? 'h1' : 'h2';
  const styles = overview ? ov : s;
  return (
    <div className={styles.courseCopy}>
      {overview && <span className={ov.courseLabel}>系列课程</span>}
      <Heading className={styles.courseTitle} title={course.courseDirectory}>
        {title}
      </Heading>
      {overview && description && <p className={ov.description}>{description}</p>}
      {overview && <CourseSummary episodes={course.episodes} />}
    </div>
  );
}

/** 课程数据直接来自快照。未打开课节时同一入口以课程总览展示。 */
export function CourseEpisodeBar({
  course,
  coverRevision = 0,
  backgroundWorks,
  send,
  overview = false,
  previewing = false,
}: {
  course: CourseSnapshot;
  coverRevision?: number;
  backgroundWorks?: WorkbenchSnapshot['backgroundWorks'];
  send: Send;
  overview?: boolean;
  previewing?: boolean;
}) {
  const [dialog, setDialog] = useState<'episode' | 'provenance' | null>(null);
  const { activeEpisodeId, episodes } = course;
  const createLabel = episodes.length === 0 ? '创建第一节课' : '新建课节';
  const openCreate = () => setDialog('episode');
  const closeCourse = () => void send({ type: 'close_course' });

  return (
    <section
      className={overview ? ov.overview : s.course}
      data-overview={overview || undefined}
      aria-label={overview ? '课程总览' : '课程导航'}
    >
      {overview && (
        <Button className={ov.back} onClick={closeCourse}>
          <Icon icon={ArrowLeft01Icon} size={16} />
          返回工程库
        </Button>
      )}
      <div className={overview ? ov.hero : s.courseHeader}>
        <CourseHeaderCopy course={course} overview={overview} />
        <CourseHeaderActions
          overview={overview}
          createLabel={createLabel}
          activeEpisodeId={activeEpisodeId}
          previewing={previewing}
          send={send}
          onOpenCreate={openCreate}
          onOpenProvenance={() => setDialog('provenance')}
          onCloseCourse={closeCourse}
        />
      </div>
      {episodes.length > 0 ? (
        <CourseEpisodeList
          course={course}
          coverRevision={coverRevision}
          backgroundWorks={backgroundWorks}
          send={send}
          overview={overview}
        />
      ) : (
        <CourseEmptyState overview={overview} createLabel={createLabel} onOpenCreate={openCreate} />
      )}
      {dialog === 'episode' && <CreateEpisodeDialog send={send} close={() => setDialog(null)} />}
      {dialog === 'provenance' && (
        <CourseProvenancePanel course={course} send={send} close={() => setDialog(null)} />
      )}
    </section>
  );
}
