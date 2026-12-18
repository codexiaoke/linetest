import { useState } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { Settings02Icon } from '@hugeicons/core-free-icons';
import { CourseEpisodeBar, CreateCourseDialog } from '../../features/course';
import type { Send } from '../../shared/model';
import { BrandLogo, Button, Icon, CreateWorkForm } from '../../shared/ui';
import { ProjectActions } from './GalleryHeader';
import { ProjectGallery } from './ProjectGallery';
import { useLaunchShortcuts, type WelcomeDialog } from './useLaunchShortcuts';
import s from './WelcomePage.module.css';

function WelcomeHome({ snapshot, send }: { snapshot: WorkbenchSnapshot; send: Send }) {
  const [dialog, setDialog] = useState<WelcomeDialog>(null);
  useLaunchShortcuts(send, dialog, setDialog);
  const hasRecent = snapshot.recentWorks.length > 0 || snapshot.recentCourses.length > 0;
  function close() {
    setDialog(null);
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
            <ProjectActions showLabel send={send} openDialog={setDialog} />
          </div>
        </div>
      )}
      {dialog === 'course' ? (
        <CreateCourseDialog send={send} close={close} />
      ) : dialog ? (
        <CreateWorkForm
          guides={snapshot.creativeGuides}
          send={send}
          done={close}
          projectsDirectory={snapshot.projectsDirectory}
        />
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
    <div className={s.welcome} data-creation="">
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
