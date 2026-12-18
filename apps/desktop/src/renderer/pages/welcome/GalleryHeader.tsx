import { useRef, useState } from 'react';
import { isMacPlatform } from '../../shared/model';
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
import type { WelcomeDialog } from './useLaunchShortcuts';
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
  const [searching, setSearching] = useState(false);
  const reveal = useRef<HTMLButtonElement>(null);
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
        {searching || query ? (
          <div className={s.searchBox}>
            <Icon icon={Search01Icon} size={14} />
            <TextField
              autoFocus
              type="search"
              onBlur={() => setSearching(false)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
                event.preventDefault();
                onQueryChange('');
                setSearching(false);
                requestAnimationFrame(() => reveal.current?.focus());
              }}
              aria-label="搜索最近项目"
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              spellCheck={false}
              placeholder="搜索标题或路径"
            />
          </div>
        ) : (
          <Button
            ref={reveal}
            iconOnly
            title="搜索最近项目"
            aria-label="搜索最近项目"
            onClick={() => setSearching(true)}
          >
            <Icon icon={Search01Icon} size={17} />
          </Button>
        )}
        <ProjectActions send={send} openDialog={openDialog} />
      </div>
    </div>
  );
}

/** 没有历史记录时也要能打开本地作品、系列课程和个人模板。 */
export function ProjectActions({
  showLabel = false,
  send,
  openDialog,
}: {
  showLabel?: boolean;
  send: Send;
  openDialog: (dialog: WelcomeDialog) => void;
}) {
  return (
    <>
      <Button
        iconOnly={!showLabel}
        aria-label="打开本地作品"
        title={isMacPlatform() ? '打开本地作品 (⌘O)' : '打开本地作品 (Ctrl+O)'}
        aria-keyshortcuts="Meta+O Control+O"
        onClick={() => void send({ type: 'open_work' })}
      >
        <Icon icon={FolderOpenIcon} size={17} />
        {showLabel && '打开本地作品'}
      </Button>
      <Button
        className={s.createButton}
        size="md"
        variant="primary"
        aria-keyshortcuts="Meta+N Control+N"
        title="新建作品"
        onClick={() => openDialog('16:9')}
      >
        <Icon icon={PlusSignIcon} size={16} />
        新建作品
      </Button>
      <DropdownMenu
        label="更多"
        items={[
          {
            label: '旧版模板与导入',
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
