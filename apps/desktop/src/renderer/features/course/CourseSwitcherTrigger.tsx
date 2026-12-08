import { useState } from 'react';
import { ArrowDown01Icon } from '@hugeicons/core-free-icons';
import type { CourseSnapshot } from '@linetest/contracts';
import { timecode, type Send } from '../../shared/model';
import { Button, Dialog, Icon } from '../../shared/ui';
import { CourseProvenancePanel } from './CourseProvenancePanel';
import { CreateEpisodeDialog } from './CreateEpisodeDialog';
import s from './CourseWorkspace.module.css';

/**
 * 顶栏紧凑课程切换入口：零占用主编辑区纵向高度，点击后在弹框中集中切换课节、同步模板与扫描出处。
 */
export function CourseSwitcherTrigger({
  course,
  currentTitle,
  send,
  previewing = false,
}: {
  course: CourseSnapshot;
  currentTitle: string;
  send: Send;
  previewing?: boolean;
}) {
  const [modal, setModal] = useState<'manager' | 'episode' | 'provenance' | null>(null);
  const episodes = course.episodes.toSorted((a, b) => a.order - b.order);
  const { activeEpisodeId } = course;
  const activeIndex = episodes.findIndex((ep) => ep.episodeId === activeEpisodeId);
  const activeEpisode = activeIndex >= 0 ? episodes[activeIndex] : undefined;
  const reviewTotal = episodes.reduce((sum, ep) => sum + ep.needsReviewCount, 0);
  const staleTotal = course.staleHits.length;
  const alertCount = Math.max(reviewTotal, staleTotal);
  const canManageStyle = activeEpisodeId !== null && !previewing;
  const courseTitle = course.course.metadata.title;
  const displayTitle = activeEpisode?.title ?? currentTitle;

  return (
    <>
      <Button
        size="xs"
        className={s.switcherTrigger}
        aria-label="切换课节与课程管理"
        aria-haspopup="dialog"
        aria-expanded={modal !== null}
        title={`${courseTitle} · ${displayTitle}（点击打开课程与课节管理）`}
        onClick={() => setModal('manager')}
      >
        <span className={s.switcherCourse}>
          {courseTitle}
          {episodes.length > 0 && activeIndex >= 0
            ? ` ${activeIndex + 1}/${episodes.length}`
            : ` (${episodes.length})`}
        </span>
        <span className={s.switcherSep} aria-hidden="true">
          /
        </span>
        <strong className={s.switcherEpisode}>{displayTitle}</strong>
        {alertCount > 0 && (
          <span className={s.switcherAlert} title={`${alertCount} 处待核对或出处已变更`}>
            <i aria-hidden="true" />
            {alertCount}
          </span>
        )}
        <Icon icon={ArrowDown01Icon} size={12} />
      </Button>

      {modal === 'manager' && (
        <Dialog title={courseTitle} close={() => setModal(null)}>
          <div className={s.dialogBody}>
            {course.course.metadata.description && (
              <p className={s.description}>{course.course.metadata.description}</p>
            )}
            <div className={s.dialogActions}>
              <Button variant="subtle" onClick={() => setModal('episode')}>
                {episodes.length === 0 ? '创建第一节课' : '新建课节'}
              </Button>
              <Button
                disabled={!canManageStyle}
                title="用当前课节风格更新课程模板"
                onClick={() => {
                  if (canManageStyle) {
                    void send({ type: 'save_course_style_template', episodeId: activeEpisodeId });
                    setModal(null);
                  }
                }}
              >
                存为课程模板
              </Button>
              <Button
                disabled={!canManageStyle}
                title="将课程模板应用到当前课节"
                onClick={() => {
                  if (canManageStyle) {
                    void send({ type: 'apply_course_style', episodeId: activeEpisodeId });
                    setModal(null);
                  }
                }}
              >
                同步模板
              </Button>
              <Button
                aria-haspopup="dialog"
                title="查看和扫描跨课节出处"
                onClick={() => setModal('provenance')}
              >
                扫出处{staleTotal > 0 ? ` (${staleTotal})` : ''}
              </Button>
              <Button
                onClick={() => {
                  setModal(null);
                  void send({ type: 'close_course' });
                }}
              >
                关闭课程
              </Button>
            </div>
            {episodes.length > 0 ? (
              <ul className={s.dialogEpisodes} aria-label="课节列表">
                {episodes.map((episode) => (
                  <li key={episode.episodeId}>
                    <Button
                      className={s.episode}
                      aria-current={episode.episodeId === activeEpisodeId ? 'true' : undefined}
                      disabled={!episode.exists}
                      title={episode.relativeDir}
                      onClick={() => {
                        setModal(null);
                        if (episode.episodeId !== activeEpisodeId) {
                          void send({ type: 'open_course_episode', episodeId: episode.episodeId });
                        }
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
                            <span className={s.license}>
                              {episode.unconfirmedLicenseCount} 项授权未确认
                            </span>
                          )}
                        </span>
                      ) : (
                        <small>目录缺失</small>
                      )}
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={s.empty}>暂无课节</p>
            )}
          </div>
        </Dialog>
      )}

      {modal === 'episode' && <CreateEpisodeDialog send={send} close={() => setModal(null)} />}
      {modal === 'provenance' && (
        <CourseProvenancePanel course={course} send={send} close={() => setModal(null)} />
      )}
    </>
  );
}
