import { useEffect, useRef, useState } from 'react';
import { isTemporaryProjectPath } from '@linetest/contracts';
import { Cancel01Icon, FolderOpenIcon, Image01Icon, RefreshIcon } from '@hugeicons/core-free-icons';
import { assetDuration, type Send } from '../../shared/model';
import { useProjectCover, type LoadedProjectCover } from '../../shared/state';
import { Button, DropdownMenu, Icon, recentWorkTitle } from '../../shared/ui';
import { formatRelativeTime, type RecentProject } from './recent-projects';
import s from './ProjectCard.module.css';

/** 最近列表没有数量上限，接近视口才申请封面，避免启动时排队渲染整座作品库。 */
function useVisibleCover(item: RecentProject, revision: number) {
  const ref = useRef<HTMLLIElement>(null);
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (visible || !ref.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setVisible(true);
      },
      { rootMargin: '240px' },
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [visible]);
  const cover = useProjectCover(item.kind, visible ? item.path : undefined, revision);
  return { ref, cover };
}

/** 只检测自动首帧的纯黑淡入。自定义封面始终尊重用户选择。 */
function blackFrame(image: HTMLImageElement, source: LoadedProjectCover['source']) {
  if (source === 'custom') return false;
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 18;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return ctx
    .getImageData(0, 0, canvas.width, canvas.height)
    .data.every((channel, i) => i % 4 === 3 || channel < 12);
}

function isPortraitWork(item: RecentProject) {
  return item.kind === 'work' && item.aspectRatio === '9:16';
}

function ProjectCover({
  item,
  cover,
  title,
}: {
  item: RecentProject;
  cover: LoadedProjectCover | null;
  title: string;
}) {
  const [image, setImage] = useState<{ url: string; portrait: boolean; blank: boolean }>();
  const vertical = isPortraitWork(item);
  const loaded = image?.url === cover?.url ? image : undefined;
  const portrait = loaded?.portrait ?? vertical;
  return (
    <span
      className={s.cover}
      data-kind={item.kind}
      data-aspect={item.aspectRatio}
      data-cover-source={cover?.source}
      data-portrait={cover && portrait ? 'true' : undefined}
      aria-hidden="true"
    >
      {cover && !loaded?.blank ? (
        <>
          {portrait && <img className={s.coverBackdrop} src={cover.url} alt="" />}
          <img
            className={portrait ? s.coverImagePortrait : s.coverImage}
            src={cover.url}
            alt=""
            draggable={false}
            onError={() => setImage({ url: cover.url, portrait, blank: true })}
            onLoad={({ currentTarget: img }) =>
              setImage({
                url: cover.url,
                portrait: img.naturalHeight > img.naturalWidth,
                blank: blackFrame(img, cover.source),
              })
            }
          />
        </>
      ) : (
        <span className={s.coverFrame}>
          <span>{title}</span>
        </span>
      )}
      {vertical && (
        <span className={s.vertical} title="竖屏 9:16">
          9:16
        </span>
      )}
    </span>
  );
}

function ProjectCardActions({
  item,
  custom,
  send,
}: {
  item: RecentProject;
  custom: boolean;
  send: Send;
}) {
  const { kind, path: directory } = item;
  return (
    <div className={s.cardActions}>
      <DropdownMenu
        label={'更多操作 ' + item.title}
        items={[
          {
            label: custom ? '更换封面' : '自定义封面',
            icon: Image01Icon,
            run: () => void send({ type: 'set_project_cover', kind, directory }),
          },
          ...(custom
            ? [
                {
                  label: '恢复默认首帧',
                  icon: RefreshIcon,
                  run: () => void send({ type: 'clear_project_cover', kind, directory }),
                },
              ]
            : []),
          {
            label: '从最近列表移除',
            detail: '保留文件',
            groupStart: true,
            icon: Cancel01Icon,
            run: () =>
              void send({
                type: kind === 'course' ? 'remove_recent_course' : 'remove_recent_work',
                path: directory,
              }),
          },
        ]}
      />
    </div>
  );
}

/** 仅调整显示名，查找、打开、自定义封面和移除始终使用原始路径。 */
export function ProjectCard({
  item,
  now,
  send,
  coverRevision,
}: {
  item: RecentProject;
  now: Date;
  send: Send;
  coverRevision: number;
}) {
  const isCourse = item.kind === 'course';
  const title = isCourse ? item.title : recentWorkTitle(item.title);
  const when = formatRelativeTime(item.accessedAtMs, now);
  const { ref, cover } = useVisibleCover(item, coverRevision);
  const duration =
    !isCourse && cover?.durationTicks ? assetDuration(cover.durationTicks) : undefined;
  return (
    <li ref={ref} className={s.card}>
      <Button
        className={s.cardOpen}
        title={item.path}
        aria-description={isPortraitWork(item) ? '竖屏 9:16' : undefined}
        onClick={() =>
          void send({ type: isCourse ? 'open_course' : 'open_work', directory: item.path })
        }
      >
        <ProjectCover item={item} cover={cover} title={title} />
        <span className={s.cardMeta}>
          <strong>{title}</strong>
          <span className={s.cardDetails}>
            {isCourse && <span>系列课</span>}
            {duration && <span>{duration}</span>}
            {when && <time dateTime={item.updatedAt}>{when}</time>}

            {isTemporaryProjectPath(item.path) && (
              <span
                className={s.temporary}
                title="还没存进作品库。系统可能清理临时文件，请将整个文件夹移到作品库。"
              >
                <Icon icon={FolderOpenIcon} size={13} />
                临时存放
              </span>
            )}
          </span>
        </span>
      </Button>
      <ProjectCardActions item={item} custom={cover?.source === 'custom'} send={send} />
    </li>
  );
}
