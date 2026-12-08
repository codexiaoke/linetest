import { useEffect } from 'react';
import { FolderOpenIcon, Layers01Icon, PlayIcon, PlusSignIcon } from '@hugeicons/core-free-icons';
import type { AspectRatio } from '@linetest/contracts';
import { CreateCourseDialog } from '../../features/course';
import type { Send } from '../../shared/model';
import { Button, CreateWorkForm, Dialog, Icon, isShortcutReserved } from '../../shared/ui';
import s from './WelcomePage.module.css';

/** 当前创建弹窗；画幅值同时指定新建作品表单的初始选项。 */
export type WelcomeDialog = AspectRatio | 'course' | null;

/** 欢迎页的创建和打开入口，目录选择交给宿主。 */
export function WelcomeLaunch({
  send,
  dialog,
  onDialogChange,
}: {
  send: Send;
  dialog: WelcomeDialog;
  onDialogChange: (dialog: WelcomeDialog) => void;
}) {
  useEffect(() => {
    if (dialog) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || isShortcutReserved(e)) return;
      const key = e.key.toLowerCase();
      if (key === 'n') {
        e.preventDefault();
        onDialogChange('16:9');
      } else if (key === 'o') {
        e.preventDefault();
        void send({ type: 'open_work' });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dialog, onDialogChange, send]);

  const close = () => onDialogChange(null);
  return (
    <>
      <section className={s.launch} aria-labelledby="welcome-heading">
        <div className={s.hero}>
          <div className={s.heroCopy}>
            <h1 id="welcome-heading">开始创作你的下一部视频</h1>
            <p>可视化多轨剪辑 · AI 配音与字幕 · 一键高清导出</p>
            <div className={s.heroActions}>
              <Button
                className={s.start}
                variant="primary"
                title="新建作品"
                aria-keyshortcuts="Meta+N Control+N"
                onClick={() => onDialogChange('16:9')}
              >
                <Icon icon={PlusSignIcon} size={17} />
                开始创作
                <kbd className={s.shortcut} aria-hidden="true">
                  ⌘N
                </kbd>
              </Button>
              <div className={s.presets}>
                <Button className={s.pill} onClick={() => onDialogChange('16:9')}>
                  16:9 横屏
                </Button>
                <Button className={s.pill} onClick={() => onDialogChange('9:16')}>
                  9:16 竖屏
                </Button>
              </div>
            </div>
          </div>
          <div className={s.heroArt} aria-hidden="true">
            <div className={s.heroEditor}>
              <div className={s.heroScreen}>
                <Icon icon={PlayIcon} size={24} />
              </div>
              <div className={s.heroTracks}>
                <i />
                <i />
                <i />
              </div>
            </div>
            <div className={s.heroPortrait}>
              <i />
            </div>
          </div>
        </div>
        <div className={s.launchLinks}>
          <Button
            className={s.pill}
            title="打开已有作品目录"
            aria-keyshortcuts="Meta+O Control+O"
            onClick={() => void send({ type: 'open_work' })}
          >
            <Icon icon={FolderOpenIcon} size={16} />
            打开本地作品
            <kbd className={s.shortcut} aria-hidden="true">
              ⌘O
            </kbd>
          </Button>
          <Button className={s.pill} onClick={() => onDialogChange('course')}>
            <Icon icon={PlusSignIcon} size={16} />
            新建系列课程
          </Button>
          <Button className={s.pill} onClick={() => void send({ type: 'open_course' })}>
            <Icon icon={Layers01Icon} size={16} />
            打开系列课程
          </Button>
        </div>
      </section>

      {dialog === 'course' ? (
        <CreateCourseDialog send={send} close={close} />
      ) : dialog ? (
        <Dialog title="新建作品" close={close}>
          <CreateWorkForm send={send} done={close} defaultAspectRatio={dialog} />
        </Dialog>
      ) : null}
    </>
  );
}
