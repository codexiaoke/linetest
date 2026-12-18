import {
  Film01Icon,
  FolderOpenIcon,
  Layers01Icon,
  PlusSignIcon,
  Search01Icon,
} from '@hugeicons/core-free-icons';
import type { Send } from '../../shared/model';
import { Button, DropdownMenu, Icon, SegmentedControl, TextField } from '../../shared/ui';
import { FILTER_LABELS, type ProjectFilter } from './recent-projects';
import type { WelcomeDialog } from './WelcomeLaunch';
import s from './WelcomePage.module.css';

/** 最近项目画廊顶栏：分类筛选、搜索与打开/新建课程入口。 */
export function GalleryHeader({
  hasCourses,
  effectiveCategory,
  counts,
  query,
  send,
  onSelectCategory,
  onQueryChange,
  openDialog,
}: {
  hasCourses: boolean;
  effectiveCategory: ProjectFilter;
  counts: Record<ProjectFilter, number>;
  query: string;
  send: Send;
  onSelectCategory: (next: ProjectFilter) => void;
  onQueryChange: (next: string) => void;
  openDialog: (dialog: WelcomeDialog) => void;
}) {
  return (
    <div className={s.libraryHead}>
      <div className={s.libraryHeading}>
        <h1 className={s.libraryTitle}>最近作品</h1>
        {!hasCourses && <span className={s.libraryCount}>{counts.all}</span>}
        {hasCourses && (
          <div className={s.filters}>
            <SegmentedControl<ProjectFilter>
              label="项目分类"
              value={effectiveCategory}
              onChange={onSelectCategory}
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
        )}
      </div>
      <div className={s.libraryControls}>
        <div className={s.searchBox}>
          <Icon icon={Search01Icon} size={14} />
          <TextField
            type="search"
            aria-label="搜索最近项目"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            spellCheck={false}
            placeholder="搜索标题或路径"
          />
        </div>
        <ProjectActions send={send} openDialog={openDialog} />
      </div>
    </div>
  );
}

/** 没有历史记录时也要能打开本地作品、系列课程和个人模板。 */
export function ProjectActions({
  send,
  openDialog,
}: {
  send: Send;
  openDialog: (dialog: WelcomeDialog) => void;
}) {
  return (
    <>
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
      <DropdownMenu
        label="更多"
        items={[
          {
            label: '自定义标题与保存位置…',
            icon: PlusSignIcon,
            run: () => openDialog('16:9'),
          },
          {
            label: '我的成片模板',
            icon: Film01Icon,
            run: () => openDialog('templates'),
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
    </>
  );
}
