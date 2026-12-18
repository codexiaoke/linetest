import { useState } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { Settings02Icon } from '@hugeicons/core-free-icons';
import { CourseEpisodeBar, CreateCourseDialog } from '../../features/course';
import type { Send } from '../../shared/model';
import { BrandLogo, Button, Icon, CreateWorkForm, Dialog } from '../../shared/ui';
import { BlueprintGallery, type Blueprint } from './BlueprintGallery';
import { ProjectActions } from './GalleryHeader';
import { ProjectGallery, RECENT_PROJECTS_PAGE_SIZE } from './ProjectGallery';
import { useLaunchShortcuts, type WelcomeDialog } from './useLaunchShortcuts';
import s from './WelcomePage.module.css';

export { RECENT_PROJECTS_PAGE_SIZE };

function WelcomeHome({ snapshot, send }: { snapshot: WorkbenchSnapshot; send: Send }) {
  const [dialog, setDialog] = useState<WelcomeDialog>(null);
  const [creating, setCreating] = useState(false);
  const [selectedId, setSelectedId] = useState<string>();
  useLaunchShortcuts(send, dialog, setDialog);
  const selected = snapshot.templates.blueprints.find(
    (item) => item.source === 'user' && item.id === selectedId,
  );
  const hasRecent = snapshot.recentWorks.length > 0 || snapshot.recentCourses.length > 0;
  function close() {
    setSelectedId(undefined);
    setDialog(null);
  }
  async function start(blueprint: Blueprint) {
    if (creating) return;
    setCreating(true);
    try {
      await send({
        type: 'create_work',
        title: blueprint.name,
        useDefaultLibrary: true,
        aspectRatio: blueprint.defaultAspectRatio,
        blueprintId: blueprint.id,
        styleKitId: blueprint.defaultStyleKitId,
      });
    } finally {
      setCreating(false);
    }
  }
  return (
    <>
      {hasRecent ? (
        <ProjectGallery
          recentWorks={snapshot.recentWorks}
          recentCourses={snapshot.recentCourses}
          coverRevision={snapshot.coverRevision}
          send={send}
          openDialog={setDialog}
        />
      ) : (
        <div className={s.first}>
          <h1>会说话，就会做视频</h1>
          <p>新建一个作品，告诉 AI 导演你想怎么剪。</p>
          <div className={s.firstActions}>
            <ProjectActions send={send} openDialog={setDialog} />
          </div>
        </div>
      )}
      {dialog === 'templates' ? (
        <Dialog title="旧版模板与导入" size="wide" close={close}>
          <BlueprintGallery
            send={send}
            templateNotice={snapshot.templateNotice}
            templates={snapshot.templates}
            selected={selected}
            creating={creating}
            onSelect={(item) => {
              setSelectedId(item.id);
              setDialog(item.defaultAspectRatio);
            }}
            onStart={start}
          />
        </Dialog>
      ) : dialog === 'course' ? (
        <CreateCourseDialog send={send} close={close} />
      ) : dialog ? (
        <Dialog title="新建作品" close={close}>
          <CreateWorkForm
            send={send}
            snapshot={snapshot}
            initialTemplate={selected}
            done={close}
            defaultAspectRatio={dialog}
            projectsDirectory={snapshot.projectsDirectory}
          />
        </Dialog>
      ) : null}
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
