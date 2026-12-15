import { useEffect, useRef, useState } from 'react';
import { ArrowRight01Icon } from '@hugeicons/core-free-icons';
import { BackgroundWorkBadge, episodeDirectory, episodeStatus } from './BackgroundWorkBadge';
import type { CourseSnapshot, WorkbenchSnapshot } from '@linetest/contracts';
import { timecode, type Send } from '../../shared/model';
import { useProjectCover } from '../../shared/state';
import { Button, Icon } from '../../shared/ui';
import ov from './CourseOverview.module.css';
import s from './CourseWorkspace.module.css';

type CourseEpisode = CourseSnapshot['episodes'][number];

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
    <span className={ov.cover} data-cover-source={cover?.source}>
      {cover ? (
        <img className={ov.coverImage} src={cover.url} alt="" draggable={false} />
      ) : (
        <span className={ov.coverArt} aria-hidden="true">
          <span className={ov.coverFrame} />
        </span>
      )}
      <span className={ov.episodeNumber}>第 {index + 1} 集</span>
      {durationTicks !== undefined && (
        <>
          <span className={ov.coverTime}>{timecode(durationTicks)}</span>
          <span className={ov.coverAction} aria-hidden="true">
            打开这一集 <Icon icon={ArrowRight01Icon} size={14} />
          </span>
        </>
      )}
    </span>
  );
}

function EpisodeStats({
  episode,
  overview,
  status,
}: {
  episode: CourseEpisode;
  overview: boolean;
  status: ReturnType<typeof episodeStatus>;
}) {
  const styles = overview ? ov : s;
  if (!episode.exists) {
    return <small className={overview ? ov.missing : undefined}>目录缺失</small>;
  }
  const isHealthy =
    !status && overview && episode.needsReviewCount === 0 && episode.unconfirmedLicenseCount === 0;
  return (
    <span className={styles.episodeStats}>
      {status && <BackgroundWorkBadge status={status} />}
      {!overview && <span className={s.timecode}>{timecode(episode.durationTicks)}</span>}
      {episode.needsReviewCount > 0 && (
        <span className={styles.review}>
          <i aria-hidden="true" />
          {episode.needsReviewCount} 待核对
        </span>
      )}
      {episode.unconfirmedLicenseCount > 0 && (
        <span className={styles.license}>{episode.unconfirmedLicenseCount} 项授权未确认</span>
      )}
      {isHealthy && <span className={ov.healthy}>状态正常</span>}
    </span>
  );
}

/** 展示课程下的全部课节；总览态以封面卡片网格呈现，紧凑态以横向条呈现。 */
export function CourseEpisodeList({
  course,
  backgroundWorks,
  coverRevision,
  send,
  overview,
}: {
  course: CourseSnapshot;
  backgroundWorks?: WorkbenchSnapshot['backgroundWorks'] | undefined;
  coverRevision: number;
  send: Send;
  overview: boolean;
}) {
  const [works, setWorks] = useState<WorkbenchSnapshot['backgroundWorks']>([]);
  useEffect(() => {
    // 总览入口只传课程，订阅期间只保留后台摘要，首读不能覆盖更新的推送。
    if (backgroundWorks || !window.linetest?.subscribeSnapshot) return;
    const bridge = window.linetest;
    let initial = true;
    const unsubscribe = bridge.subscribeSnapshot((next) => {
      initial = false;
      setWorks(next.backgroundWorks);
    });
    void bridge.getSnapshot().then(
      (next) => {
        if (initial) setWorks(next.backgroundWorks);
      },
      () => undefined,
    );
    return () => {
      initial = false;
      unsubscribe();
    };
  }, [backgroundWorks]);
  const episodes = course.episodes.toSorted((a, b) => a.order - b.order);
  const active = useRef<HTMLLIElement>(null);
  useEffect(() => {
    // 切换课节会重新挂载工作台，确保长列表中仍能看见当前课节。
    active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [course.activeEpisodeId]);

  return (
    <ul className={overview ? ov.gallery : s.episodes} aria-label="课节列表">
      {episodes.map((episode, index) => {
        const directory = episodeDirectory(course.courseDirectory, episode);
        const status = episodeStatus(backgroundWorks ?? works, directory);
        const isCurrent = episode.episodeId === course.activeEpisodeId;
        return (
          <li key={episode.episodeId} ref={isCurrent ? active : undefined}>
            <Button
              className={overview ? ov.episodeCard : s.episode}
              aria-current={isCurrent ? 'true' : undefined}
              disabled={!episode.exists}
              title={episode.relativeDir}
              onClick={() => {
                if (!isCurrent)
                  void send({ type: 'open_course_episode', episodeId: episode.episodeId });
              }}
            >
              {overview && (
                <EpisodeCover
                  index={index}
                  durationTicks={episode.exists ? episode.durationTicks : undefined}
                  directory={directory}
                  coverRevision={coverRevision}
                />
              )}
              <span className={overview ? ov.cardMeta : s.episodeMeta}>
                <strong>{episode.title}</strong>
                <EpisodeStats status={status} episode={episode} overview={overview} />
              </span>
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
