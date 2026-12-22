import { BackgroundWorkBadge, episodeDirectory, episodeStatus } from './BackgroundWorkBadge';
import type { CourseSnapshot, WorkbenchSnapshot } from '@linetest/contracts';
import { timecode, type Send } from '../../shared/model';
import { Button, Dialog } from '../../shared/ui';
import sw from './CourseSwitcher.module.css';

type CourseEpisode = CourseSnapshot['episodes'][number];

function SwitcherEpisodeItem({
  episode,
  isCurrent,
  status,
  onSelect,
}: {
  episode: CourseEpisode;
  isCurrent: boolean;
  status: ReturnType<typeof episodeStatus>;
  onSelect: () => void;
}) {
  return (
    <li>
      <Button
        className={sw.episode}
        aria-current={isCurrent ? 'true' : undefined}
        disabled={!episode.exists}
        title={episode.relativeDir}
        onClick={onSelect}
      >
        <strong>{episode.title}</strong>
        {episode.exists ? (
          <span className={sw.episodeStats}>
            {status && <BackgroundWorkBadge status={status} />}
            <span className={sw.timecode}>{timecode(episode.durationTicks)}</span>
            {episode.needsReviewCount > 0 && (
              <span className={sw.review}>
                <i aria-hidden="true" />
                {episode.needsReviewCount} 待核对
              </span>
            )}
            {episode.unconfirmedLicenseCount > 0 && (
              <span className={sw.license}>{episode.unconfirmedLicenseCount} 项授权未确认</span>
            )}
          </span>
        ) : (
          <small>目录缺失</small>
        )}
      </Button>
    </li>
  );
}

/** 顶栏课程切换弹框：集中提供课节切换、风格模板同步与出处扫描入口。 */
export function CourseManagerDialog({
  course,
  episodes,
  backgroundWorks,
  send,
  previewing,
  onOpenEpisode,
  onOpenProvenance,
  onClose,
}: {
  course: CourseSnapshot;
  episodes: readonly CourseEpisode[];
  backgroundWorks: WorkbenchSnapshot['backgroundWorks'];
  send: Send;
  previewing: boolean;
  onOpenEpisode: () => void;
  onOpenProvenance: () => void;
  onClose: () => void;
}) {
  const { activeEpisodeId } = course;
  const canManageStyle = activeEpisodeId !== null && !previewing;
  const staleTotal = course.staleHits.length;

  return (
    <Dialog title={course.course.metadata.title} close={onClose}>
      <div className={sw.dialogBody}>
        {course.course.metadata.description && (
          <p className={sw.description}>{course.course.metadata.description}</p>
        )}
        <div className={sw.dialogActions}>
          <Button variant="subtle" onClick={onOpenEpisode}>
            {episodes.length === 0 ? '创建第一节课' : '新建课节'}
          </Button>
          <Button
            disabled={!canManageStyle}
            title="用当前课节风格更新课程模板"
            onClick={() => {
              if (!canManageStyle) return;
              void send({ type: 'save_course_style_template', episodeId: activeEpisodeId });
              onClose();
            }}
          >
            存为课程模板
          </Button>
          <Button
            disabled={!canManageStyle}
            title="将课程模板应用到当前课节"
            onClick={() => {
              if (!canManageStyle) return;
              void send({ type: 'apply_course_style', episodeId: activeEpisodeId });
              onClose();
            }}
          >
            同步模板
          </Button>
          <Button aria-haspopup="dialog" title="查看和扫描跨课节出处" onClick={onOpenProvenance}>
            扫出处{staleTotal > 0 ? ` (${staleTotal})` : ''}
          </Button>
          <Button
            onClick={() => {
              onClose();
              void send({ type: 'close_course' });
            }}
          >
            关闭课程
          </Button>
        </div>
        {episodes.length > 0 ? (
          <ul className={sw.dialogEpisodes} aria-label="课节列表">
            {episodes.map((episode) => (
              <SwitcherEpisodeItem
                key={episode.episodeId}
                episode={episode}
                status={episodeStatus(
                  backgroundWorks,
                  episodeDirectory(course.courseDirectory, episode),
                )}
                isCurrent={episode.episodeId === activeEpisodeId}
                onSelect={async () => {
                  // 切换可能被用户取消，确实打开了才关闭，否则还停在课节列表里重新选。
                  const { episodeId } = episode;
                  if (
                    episodeId === activeEpisodeId ||
                    (await send({ type: 'open_course_episode', episodeId }))
                  )
                    onClose();
                }}
              />
            ))}
          </ul>
        ) : (
          <p className={sw.empty}>暂无课节</p>
        )}
      </div>
    </Dialog>
  );
}
