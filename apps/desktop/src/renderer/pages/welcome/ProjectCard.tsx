import { useState } from 'react';
import { isTemporaryProjectPath } from '@linetest/contracts';
import { Cancel01Icon, Image01Icon, RefreshIcon } from '@hugeicons/core-free-icons';
import type { Send } from '../../shared/model';
import { useProjectCover } from '../../shared/state';
import { Button, Icon } from '../../shared/ui';
import { FILTER_LABELS, formatRelativeTime, type RecentProject } from './recent-projects';
import s from './ProjectCard.module.css';

function aspectLabel(aspectRatio: RecentProject['aspectRatio']): string | undefined {
  if (aspectRatio === '9:16') return '9:16 竖屏';
  if (aspectRatio === '16:9') return '16:9 横屏';
  return undefined;
}

function buildCardMetaText(item: RecentProject, showKindLabel: boolean): string {
  const isCourse = item.kind === 'course';
  const kindText = isCourse ? '系列课' : showKindLabel ? FILTER_LABELS[item.kind] : undefined;
  const ratioText = isCourse ? undefined : aspectLabel(item.aspectRatio);
  const parts = [kindText, ratioText].filter(Boolean);
  return parts.join(' · ') || '作品';
}

function ProjectCover({
  item,
  cover,
  isPortraitCover,
  onImageOrientation,
}: {
  item: RecentProject;
  cover: ReturnType<typeof useProjectCover>;
  isPortraitCover: boolean;
  onImageOrientation: (url: string, portrait: boolean) => void;
}) {
  return (
    <span
      className={s.cover}
      data-kind={item.kind}
      data-aspect={item.aspectRatio}
      data-cover-source={cover?.source}
      data-portrait={cover && isPortraitCover ? 'true' : undefined}
    >
      {cover ? (
        <>
          {isPortraitCover && (
            <img className={s.coverBackdrop} src={cover.url} alt="" aria-hidden="true" />
          )}
          <img
            className={isPortraitCover ? s.coverImagePortrait : s.coverImage}
            src={cover.url}
            alt=""
            draggable={false}
            onLoad={(event) => {
              const img = event.currentTarget;
              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                onImageOrientation(cover.url, img.naturalHeight > img.naturalWidth);
              }
            }}
          />
        </>
      ) : (
        <span className={s.coverArt} aria-hidden="true">
          <span className={s.coverFrame}>
            <span />
          </span>
          <span className={s.coverTrack} />
        </span>
      )}
    </span>
  );
}

function ProjectCardActions({
  item,
  isCustomCover,
  send,
}: {
  item: RecentProject;
  isCustomCover: boolean;
  send: Send;
}) {
  const isCourse = item.kind === 'course';
  return (
    <div className={s.cardActions}>
      <Button
        className={s.cardAction}
        iconOnly
        aria-label={`自定义封面 ${item.title}`}
        title={isCustomCover ? '更换自定义封面' : '自定义封面'}
        onClick={() =>
          void send({ type: 'set_project_cover', kind: item.kind, directory: item.path })
        }
      >
        <Icon icon={Image01Icon} size={14} />
      </Button>
      {isCustomCover && (
        <Button
          className={s.cardAction}
          iconOnly
          aria-label={`恢复默认首帧 ${item.title}`}
          title="恢复默认第一帧封面"
          onClick={() =>
            void send({ type: 'clear_project_cover', kind: item.kind, directory: item.path })
          }
        >
          <Icon icon={RefreshIcon} size={14} />
        </Button>
      )}
      <Button
        className={s.remove}
        iconOnly
        aria-label={`从最近${isCourse ? '课程' : '作品'}移除 ${item.title}`}
        title="从最近列表移除（保留磁盘文件）"
        onClick={() =>
          void send({
            type: isCourse ? 'remove_recent_course' : 'remove_recent_work',
            path: item.path,
          })
        }
      >
        <Icon icon={Cancel01Icon} size={14} />
      </Button>
    </div>
  );
}

/** 最近作品或课程的单张卡片，支持封面预览、竖屏模糊衬底与快捷操作。 */
export function ProjectCard({
  item,
  now,
  send,
  coverRevision,
  showKindLabel,
}: {
  item: RecentProject;
  now: Date;
  send: Send;
  coverRevision: number;
  showKindLabel: boolean;
}) {
  const isCourse = item.kind === 'course';
  const when = formatRelativeTime(item.accessedAtMs, now);
  const cover = useProjectCover(item.kind, item.path, coverRevision);
  const [loadedOrientation, setLoadedOrientation] = useState<{
    url: string;
    portrait: boolean;
  }>();
  const isPortraitCover =
    cover && loadedOrientation?.url === cover.url
      ? loadedOrientation.portrait
      : item.aspectRatio === '9:16' && !isCourse;
  const isCustomCover = cover?.source === 'custom';
  const isTemporary = isTemporaryProjectPath(item.path);

  return (
    <li className={s.card}>
      <Button
        className={s.cardOpen}
        title={item.path}
        onClick={() =>
          void send({ type: isCourse ? 'open_course' : 'open_work', directory: item.path })
        }
      >
        <ProjectCover
          item={item}
          cover={cover}
          isPortraitCover={isPortraitCover}
          onImageOrientation={(url, portrait) => setLoadedOrientation({ url, portrait })}
        />
        <span className={s.cardMeta}>
          <span className={s.cardTitleRow}>
            <strong>{item.title}</strong>
            {isTemporary ? (
              <span
                className={s.tempBadge}
                title="系统可能自动清理此目录，建议把作品文件夹移到作品库"
              >
                临时位置
              </span>
            ) : null}
          </span>
          <span className={s.cardDetails}>
            <span>{buildCardMetaText(item, showKindLabel)}</span>
            {when ? <time dateTime={item.updatedAt}>{when}</time> : null}
          </span>
        </span>
      </Button>
      <ProjectCardActions item={item} isCustomCover={isCustomCover} send={send} />
    </li>
  );
}
