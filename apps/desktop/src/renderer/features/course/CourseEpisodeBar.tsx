import { useEffect, useRef, useState } from 'react';
import type { CourseSnapshot } from '@linetest/contracts';
import { timecode, type Send } from '../../shared/model';
import { Button } from '../../shared/ui';
import { CourseProvenancePanel } from './CourseProvenancePanel';
import { CreateEpisodeDialog } from './CreateEpisodeDialog';
import s from './CourseWorkspace.module.css';

function EpisodeList({ course, send }: { course: CourseSnapshot; send: Send }) {
  const episodes = course.episodes.toSorted((a, b) => a.order - b.order);
  const active = useRef<HTMLLIElement>(null);
  useEffect(() => {
    // 切换课节会重新挂载工作台，确保长列表中仍能看见当前课节。
    active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [course.activeEpisodeId]);
  return (
    <ul className={s.episodes} aria-label="课节列表">
      {episodes.map((episode) => (
        <li
          key={episode.episodeId}
          ref={episode.episodeId === course.activeEpisodeId ? active : undefined}
        >
          <Button
            className={s.episode}
            aria-current={episode.episodeId === course.activeEpisodeId ? 'true' : undefined}
            disabled={!episode.exists}
            title={episode.relativeDir}
            onClick={() => {
              if (episode.episodeId !== course.activeEpisodeId)
                void send({ type: 'open_course_episode', episodeId: episode.episodeId });
            }}
          >
            <strong>{episode.title}</strong>
            {episode.exists ? (
              <span className={s.episodeStats}>
                <span className={s.timecode}>{timecode(episode.durationTicks)}</span>
                {episode.needsReviewCount > 0 && (
                  <span className={s.review}>
                    <i aria-hidden="true" />
                    {episode.needsReviewCount} 待核对
                  </span>
                )}
                {episode.unconfirmedLicenseCount > 0 && (
                  <span className={s.license}>{episode.unconfirmedLicenseCount} 项授权未确认</span>
                )}
              </span>
            ) : (
              <small>目录缺失</small>
            )}
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** 课程数据直接来自快照。未打开课节时同一入口以课程总览展示。 */
export function CourseEpisodeBar({
  course,
  send,
  overview = false,
  previewing = false,
}: {
  course: CourseSnapshot;
  send: Send;
  overview?: boolean;
  previewing?: boolean;
}) {
  const [dialog, setDialog] = useState<'episode' | 'provenance' | null>(null);
  const { activeEpisodeId, episodes } = course;
  const canManageStyle = activeEpisodeId !== null && !previewing;
  const { title, description } = course.course.metadata;
  const Heading = overview ? 'h1' : 'h2';

  return (
    <section
      className={s.course}
      data-overview={overview || undefined}
      aria-label={overview ? '课程总览' : '课程导航'}
    >
      <div className={s.courseHeader}>
        <Heading className={s.courseTitle} title={course.courseDirectory}>
          {title}
        </Heading>
        <div className={s.actions}>
          <Button variant="subtle" onClick={() => setDialog('episode')}>
            {episodes.length === 0 ? '创建第一节课' : '新建课节'}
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
          <Button onClick={() => void send({ type: 'close_course' })}>关闭课程</Button>
        </div>
      </div>
      {overview && description && <p className={s.description}>{description}</p>}
      {episodes.length > 0 ? (
        <EpisodeList course={course} send={send} />
      ) : (
        <p className={s.empty}>暂无课节</p>
      )}
      {dialog === 'episode' && <CreateEpisodeDialog send={send} close={() => setDialog(null)} />}
      {dialog === 'provenance' && (
        <CourseProvenancePanel course={course} send={send} close={() => setDialog(null)} />
      )}
    </section>
  );
}
