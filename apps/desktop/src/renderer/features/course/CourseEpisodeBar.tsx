import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Layers01Icon,
  PlusSignIcon,
} from '@hugeicons/core-free-icons';
import type { CourseSnapshot } from '@linetest/contracts';
import { timecode, type Send } from '../../shared/model';
import { useProjectCover } from '../../shared/state';
import { Button, Icon } from '../../shared/ui';
import { CourseProvenancePanel } from './CourseProvenancePanel';
import { CreateEpisodeDialog } from './CreateEpisodeDialog';
import s from './CourseWorkspace.module.css';

function EpisodeCover({
  index,
  durationTicks,
  directory,
  coverRevision,
}: {
  index: number;
  durationTicks: number | undefined;
  directory: string | undefined;
  coverRevision: number;
}) {
  const cover = useProjectCover('work', directory, coverRevision);
  return (
    <span className={s.cover} data-cover-source={cover?.source}>
      {cover ? (
        <img className={s.coverImage} src={cover.url} alt="" draggable={false} />
      ) : (
        <span className={s.coverArt} aria-hidden="true">
          <span className={s.coverFrame} />
        </span>
      )}
      <span className={s.episodeNumber}>第 {index + 1} 集</span>
      {durationTicks !== undefined && (
        <>
          <span className={s.coverTime}>{timecode(durationTicks)}</span>
          <span className={s.coverAction} aria-hidden="true">
            打开这一集 <Icon icon={ArrowRight01Icon} size={14} />
          </span>
        </>
      )}
    </span>
  );
}

function EpisodeList({
  course,
  coverRevision,
  send,
  overview,
}: {
  course: CourseSnapshot;
  coverRevision: number;
  send: Send;
  overview: boolean;
}) {
  const episodes = course.episodes.toSorted((a, b) => a.order - b.order);
  const active = useRef<HTMLLIElement>(null);
  useEffect(() => {
    // 切换课节会重新挂载工作台，确保长列表中仍能看见当前课节。
    active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [course.activeEpisodeId]);
  return (
    <ul className={overview ? s.gallery : s.episodes} aria-label="课节列表">
      {episodes.map((episode, index) => (
        <li
          key={episode.episodeId}
          ref={episode.episodeId === course.activeEpisodeId ? active : undefined}
        >
          <Button
            className={overview ? s.episodeCard : s.episode}
            aria-current={episode.episodeId === course.activeEpisodeId ? 'true' : undefined}
            disabled={!episode.exists}
            title={episode.relativeDir}
            onClick={() => {
              if (episode.episodeId !== course.activeEpisodeId)
                void send({ type: 'open_course_episode', episodeId: episode.episodeId });
            }}
          >
            {overview && (
              <EpisodeCover
                index={index}
                durationTicks={episode.exists ? episode.durationTicks : undefined}
                directory={
                  episode.exists
                    ? course.courseDirectory.replace(/[/\\]+$/, '') + '/' + episode.relativeDir
                    : undefined
                }
                coverRevision={coverRevision}
              />
            )}
            <span className={overview ? s.cardMeta : s.episodeMeta}>
              <strong>{episode.title}</strong>
              {episode.exists ? (
                <span className={s.episodeStats}>
                  {!overview && (
                    <span className={s.timecode}>{timecode(episode.durationTicks)}</span>
                  )}
                  {episode.needsReviewCount > 0 && (
                    <span className={s.review}>
                      <i aria-hidden="true" />
                      {episode.needsReviewCount} 待核对
                    </span>
                  )}
                  {episode.unconfirmedLicenseCount > 0 && (
                    <span className={s.license}>
                      {episode.unconfirmedLicenseCount} 项授权未确认
                    </span>
                  )}
                  {overview &&
                    episode.needsReviewCount === 0 &&
                    episode.unconfirmedLicenseCount === 0 && (
                      <span className={s.healthy}>状态正常</span>
                    )}
                </span>
              ) : (
                <small className={overview ? s.missing : undefined}>目录缺失</small>
              )}
            </span>
          </Button>
        </li>
      ))}
    </ul>
  );
}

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
    <ul className={s.summary} aria-label="课程统计">
      <li>共 {episodes.length} 集</li>
      <li>
        总时长 <span className={s.timecode}>{timecode(durationTicks).split('.')[0]}</span>
      </li>
      <li className={needsReviewCount > 0 ? s.review : undefined}>{needsReviewCount} 待核对</li>
      <li className={unconfirmedLicenseCount > 0 ? s.license : undefined}>
        {unconfirmedLicenseCount} 项授权未确认
      </li>
    </ul>
  );
}

/** 课程数据直接来自快照。未打开课节时同一入口以课程总览展示。 */
export function CourseEpisodeBar({
  course,
  coverRevision = 0,
  send,
  overview = false,
  previewing = false,
}: {
  course: CourseSnapshot;
  coverRevision?: number;
  send: Send;
  overview?: boolean;
  previewing?: boolean;
}) {
  const [dialog, setDialog] = useState<'episode' | 'provenance' | null>(null);
  const { activeEpisodeId, episodes } = course;
  const canManageStyle = activeEpisodeId !== null && !previewing;
  const { title, description } = course.course.metadata;
  const Heading = overview ? 'h1' : 'h2';
  const createLabel = episodes.length === 0 ? '创建第一节课' : '新建课节';
  const openCreate = () => setDialog('episode');
  const closeCourse = () => void send({ type: 'close_course' });

  return (
    <section
      className={s.course}
      data-overview={overview || undefined}
      aria-label={overview ? '课程总览' : '课程导航'}
    >
      {overview && (
        <Button className={s.back} onClick={closeCourse}>
          <Icon icon={ArrowLeft01Icon} size={16} />
          返回工程库
        </Button>
      )}
      <div className={overview ? s.hero : s.courseHeader}>
        <div className={s.courseCopy}>
          {overview && <span className={s.courseLabel}>系列课程</span>}
          <Heading className={s.courseTitle} title={course.courseDirectory}>
            {title}
          </Heading>
          {overview && description && <p className={s.description}>{description}</p>}
          {overview && <CourseSummary episodes={episodes} />}
        </div>
        <div className={s.actions}>
          <Button variant={overview ? 'primary' : 'subtle'} onClick={openCreate}>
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
          <Button
            aria-haspopup="dialog"
            title="查看和扫描课程出处"
            onClick={() => setDialog('provenance')}
          >
            扫出处
          </Button>
          <Button onClick={closeCourse}>关闭课程</Button>
        </div>
      </div>
      {episodes.length > 0 && (
        <EpisodeList
          course={course}
          coverRevision={coverRevision}
          send={send}
          overview={overview}
        />
      )}
      {episodes.length === 0 &&
        (overview ? (
          <div className={s.emptyGallery}>
            <span className={s.emptyIcon} aria-hidden="true">
              <Icon icon={Layers01Icon} size={22} />
            </span>
            <p>暂无课节</p>
            <Button variant="primary" onClick={openCreate}>
              <Icon icon={PlusSignIcon} size={16} />
              {createLabel}
            </Button>
          </div>
        ) : (
          <p className={s.empty}>暂无课节</p>
        ))}
      {dialog === 'episode' && <CreateEpisodeDialog send={send} close={() => setDialog(null)} />}
      {dialog === 'provenance' && (
        <CourseProvenancePanel course={course} send={send} close={() => setDialog(null)} />
      )}
    </section>
  );
}
