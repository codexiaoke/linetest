import { useEffect, useState } from 'react';
import {
  isTemporaryProjectPath,
  type RecentWorkEntry,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  Film01Icon,
  FolderOpenIcon,
  Image01Icon,
  Layers01Icon,
  PlusSignIcon,
  RefreshIcon,
  Search01Icon,
  Settings02Icon,
} from '@hugeicons/core-free-icons';
import { CourseEpisodeBar } from '../../features/course';
import type { Send } from '../../shared/model';
import { useProjectCover } from '../../shared/state';
import {
  BrandLogo,
  Button,
  DropdownMenu,
  Icon,
  SegmentedControl,
  TextField,
  ThemeSwitcher,
} from '../../shared/ui';
import { WelcomeLaunch, type WelcomeDialog } from './WelcomeLaunch';
import s from './WelcomePage.module.css';

type ProjectKind = 'work' | 'course';
type ProjectFilter = 'all' | ProjectKind;
type RecentProject = RecentWorkEntry & { kind: ProjectKind; accessedAtMs: number | undefined };

const FILTER_LABELS = { all: '全部', work: '单集作品', course: '系列课程' };

/**
 * 欢迎页最近项目网格每页展示条数。
 * 容器最大宽度下网格为 4 列（minmax(252px, 1fr)），取 12 可在 4/3/2/1 列响应布局下均按整行铺满。
 */
export const RECENT_PROJECTS_PAGE_SIZE = 12;

function toRecentProject(entry: RecentWorkEntry, kind: ProjectKind): RecentProject {
  const timestampMs = Date.parse(entry.updatedAt ?? '');
  // 旧记录可能没有时间戳，排在有时间的记录之后，并保留宿主提供的顺序。
  return { ...entry, kind, accessedAtMs: Number.isNaN(timestampMs) ? undefined : timestampMs };
}

function formatRelativeTime(accessedAtMs: number | undefined, now: Date): string | undefined {
  if (accessedAtMs === undefined) return undefined;
  const elapsedMinutes = Math.floor((now.getTime() - accessedAtMs) / 60_000);
  if (elapsedMinutes < 1) return '刚刚';

  const accessed = new Date(accessedAtMs);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (accessed.toDateString() === yesterday.toDateString()) return '昨天';
  if (elapsedMinutes < 60) return elapsedMinutes + ' 分钟前';
  if (elapsedMinutes < 1_440) return Math.floor(elapsedMinutes / 60) + ' 小时前';
  const elapsedDays = Math.floor(elapsedMinutes / 1_440);
  if (elapsedDays < 7) return elapsedDays + ' 天前';
  return accessed.getMonth() + 1 + '月' + accessed.getDate() + '日';
}

function ProjectCard({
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
  const ratioLabel =
    item.aspectRatio === '9:16'
      ? '9:16 竖屏'
      : item.aspectRatio === '16:9'
        ? '16:9 横屏'
        : undefined;
  const metaParts = [
    isCourse ? '系列课' : showKindLabel ? FILTER_LABELS[item.kind] : undefined,
    !isCourse ? ratioLabel : undefined,
  ].filter(Boolean);
  return (
    <li className={s.card}>
      <Button
        className={s.cardOpen}
        title={item.path}
        onClick={() =>
          void send({ type: isCourse ? 'open_course' : 'open_work', directory: item.path })
        }
      >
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
                    setLoadedOrientation({
                      url: cover.url,
                      portrait: img.naturalHeight > img.naturalWidth,
                    });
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
            <span>{metaParts.join(' · ') || '作品'}</span>
            {when ? <time dateTime={item.updatedAt}>{when}</time> : null}
          </span>
        </span>
      </Button>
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
    </li>
  );
}

function ProjectGallery({
  recentWorks,
  recentCourses,
  coverRevision,
  send,
  openDialog,
}: Pick<WorkbenchSnapshot, 'recentWorks' | 'recentCourses' | 'coverRevision'> & {
  send: Send;
  openDialog: (dialog: WelcomeDialog) => void;
}) {
  const [category, setCategory] = useState<ProjectFilter>('all');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const search = query.trim().toLowerCase();
  const projects = [
    ...recentWorks.map((item) => toRecentProject(item, 'work')),
    ...recentCourses.map((item) => toRecentProject(item, 'course')),
  ];
  const visibleProjects = projects
    .filter(
      (item) =>
        (category === 'all' || item.kind === category) &&
        (!search ||
          item.title.toLowerCase().includes(search) ||
          item.path.toLowerCase().includes(search)),
    )
    .sort(
      (a, b) =>
        (b.accessedAtMs ?? Number.MIN_SAFE_INTEGER) - (a.accessedAtMs ?? Number.MIN_SAFE_INTEGER),
    );

  const totalPages = Math.max(1, Math.ceil(visibleProjects.length / RECENT_PROJECTS_PAGE_SIZE));
  // 列表因移除条目或外部变更缩短时，渲染期即夹回末页，避免短暂落入空页并同步收敛状态。
  const currentPage = Math.min(Math.max(1, page), totalPages);
  useEffect(() => {
    if (page !== currentPage) setPage(currentPage);
  }, [page, currentPage]);

  const pageStart = (currentPage - 1) * RECENT_PROJECTS_PAGE_SIZE;
  const pageProjects = visibleProjects.slice(pageStart, pageStart + RECENT_PROJECTS_PAGE_SIZE);
  const selectCategory = (next: ProjectFilter) => {
    setCategory(next);
    setPage(1);
  };
  const updateQuery = (next: string) => {
    setQuery(next);
    setPage(1);
  };

  const now = new Date();
  const hasCourses = recentCourses.length > 0;
  const effectiveCategory: ProjectFilter = hasCourses ? category : 'all';
  const isCourseFilter = effectiveCategory === 'course';
  const counts = { all: projects.length, work: recentWorks.length, course: recentCourses.length };
  return (
    <section className={s.library} aria-label="最近项目">
      <div className={s.libraryHead}>
        {hasCourses ? (
          <div className={s.filters}>
            <SegmentedControl<ProjectFilter>
              label="项目分类"
              value={effectiveCategory}
              onChange={selectCategory}
              options={(['all', 'work', 'course'] as const).map((value) => ({
                value,
                label: (
                  <>
                    {FILTER_LABELS[value]} <span>{counts[value]}</span>
                  </>
                ),
              }))}
            />
          </div>
        ) : (
          <div className={s.libraryHeading}>
            <h2 className={s.libraryTitle}>最近作品</h2>
            {projects.length > 0 && <span className={s.libraryCount}>{projects.length}</span>}
          </div>
        )}
        <div className={s.libraryControls}>
          <div className={s.searchBox}>
            <Icon icon={Search01Icon} size={14} />
            <TextField
              type="search"
              aria-label="搜索最近项目"
              value={query}
              onChange={(event) => updateQuery(event.target.value)}
              spellCheck={false}
              placeholder="搜索标题或路径"
            />
          </div>
          <Button
            className={s.libraryAction}
            size="sm"
            variant="subtle"
            title="打开已有作品目录"
            aria-keyshortcuts="Meta+O Control+O"
            onClick={() => void send({ type: 'open_work' })}
          >
            <Icon icon={FolderOpenIcon} size={14} />
            打开本地作品
            <kbd className={s.shortcut} aria-hidden="true">
              ⌘O
            </kbd>
          </Button>
          {hasCourses ? (
            <>
              <Button
                className={s.libraryAction}
                size="sm"
                variant="subtle"
                onClick={() => openDialog('course')}
              >
                <Icon icon={PlusSignIcon} size={14} />
                新建系列课程
              </Button>
              <Button
                className={s.libraryAction}
                size="sm"
                variant="subtle"
                onClick={() => void send({ type: 'open_course' })}
              >
                <Icon icon={Layers01Icon} size={14} />
                打开系列课程
              </Button>
            </>
          ) : (
            <DropdownMenu
              label="更多"
              items={[
                {
                  label: '自定义标题与保存位置…',
                  icon: PlusSignIcon,
                  run: () => openDialog('16:9'),
                },
                {
                  label: '新建系列课程',
                  icon: PlusSignIcon,
                  groupStart: true,
                  run: () => openDialog('course'),
                },
                {
                  label: '打开系列课程',
                  icon: Layers01Icon,
                  run: () => void send({ type: 'open_course' }),
                },
              ]}
            />
          )}
        </div>
      </div>

      {visibleProjects.length > 0 ? (
        <>
          <ul className={s.grid}>
            {pageProjects.map((item) => (
              <ProjectCard
                key={item.kind + ':' + item.path}
                item={item}
                now={now}
                send={send}
                coverRevision={coverRevision}
                showKindLabel={hasCourses}
              />
            ))}
          </ul>
          {totalPages > 1 && (
            <nav className={s.pagination} aria-label="最近项目分页">
              <Button
                variant="subtle"
                className={s.pageButton}
                disabled={currentPage <= 1}
                onClick={() => setPage(currentPage - 1)}
              >
                <Icon icon={ArrowLeft01Icon} size={14} />
                上一页
              </Button>
              <span className={s.pageStatus} aria-live="polite">
                第 <strong>{currentPage}</strong> / {totalPages} 页
              </span>
              <Button
                variant="subtle"
                className={s.pageButton}
                disabled={currentPage >= totalPages}
                onClick={() => setPage(currentPage + 1)}
              >
                下一页
                <Icon icon={ArrowRight01Icon} size={14} />
              </Button>
            </nav>
          )}
        </>
      ) : (
        <div className={s.empty}>
          <span className={s.emptyIcon} aria-hidden="true">
            <Icon
              icon={search ? Search01Icon : isCourseFilter ? Layers01Icon : Film01Icon}
              size={22}
            />
          </span>
          <strong>
            {search
              ? '没有匹配的项目'
              : '暂无最近打开的' + (category === 'all' ? '作品或课程' : FILTER_LABELS[category])}
          </strong>
          {search ? (
            <Button variant="subtle" onClick={() => updateQuery('')}>
              清空搜索
            </Button>
          ) : (
            <Button
              variant="primary"
              onClick={() => openDialog(isCourseFilter ? 'course' : '16:9')}
            >
              <Icon icon={PlusSignIcon} size={14} />
              {isCourseFilter ? '新建系列课程' : '开始创作'}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

function WelcomeHome({ snapshot, send }: { snapshot: WorkbenchSnapshot; send: Send }) {
  const [dialog, setDialog] = useState<WelcomeDialog>(null);
  return (
    <>
      <WelcomeLaunch
        send={send}
        dialog={dialog}
        onDialogChange={setDialog}
        projectsDirectory={snapshot.projectsDirectory}
      />
      <ProjectGallery
        recentWorks={snapshot.recentWorks}
        recentCourses={snapshot.recentCourses}
        coverRevision={snapshot.coverRevision}
        send={send}
        openDialog={setDialog}
      />
    </>
  );
}

/** 首页统一展示最近打开的作品与课程，并在课程打开后让位给课节总览。 */
export function WelcomePage({
  snapshot,
  send,
  openSettings,
}: {
  snapshot: WorkbenchSnapshot;
  send: Send;
  openSettings: () => void;
}) {
  return (
    <div className={s.welcome}>
      <header className={s.header}>
        <BrandLogo />
        <div className={s.headerActions}>
          <ThemeSwitcher theme={snapshot.uiTheme} send={send} />
          <Button className={s.settings} onClick={openSettings}>
            <Icon icon={Settings02Icon} size={15} />
            设置
          </Button>
        </div>
      </header>
      <div className={s.scroll}>
        <div className={s.container}>
          {snapshot.course ? (
            <CourseEpisodeBar
              key={snapshot.course.courseDirectory}
              course={snapshot.course}
              coverRevision={snapshot.coverRevision}
              send={send}
              overview
            />
          ) : (
            <WelcomeHome snapshot={snapshot} send={send} />
          )}
        </div>
      </div>
    </div>
  );
}
