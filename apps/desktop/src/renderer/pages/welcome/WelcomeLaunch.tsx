import { useEffect, useState } from 'react';
import {
  ArrowRight01Icon,
  FolderOpenIcon,
  Layers01Icon,
  PlusSignIcon,
} from '@hugeicons/core-free-icons';
import type { AspectRatio } from '@linetest/contracts';
import { CreateCourseDialog } from '../../features/course';
import type { Send } from '../../shared/model';
import {
  Button,
  CreateWorkForm,
  Dialog,
  DropdownMenu,
  Icon,
  SegmentedControl,
  TextField,
  isShortcutReserved,
} from '../../shared/ui';
import { deriveWorkTitle } from '../../shared/ui/CreateWorkForm';
import s from './WelcomePage.module.css';

/** 当前创建弹窗；画幅值同时指定新建作品表单的初始选项。 */
export type WelcomeDialog = AspectRatio | 'course' | null;

/** 欢迎页 1 步直达创作区：输入创意选比例直接开剪，自动落盘默认作品库，低频课程与自定义路径退居次级入口。 */
export function WelcomeLaunch({
  send,
  dialog,
  onDialogChange,
  projectsDirectory,
  hasCourses = false,
}: {
  send: Send;
  dialog: WelcomeDialog;
  onDialogChange: (dialog: WelcomeDialog) => void;
  projectsDirectory?: string | undefined;
  hasCourses?: boolean;
}) {
  const [idea, setIdea] = useState('');
  const [aspect, setAspect] = useState<AspectRatio>('16:9');
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (dialog) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || isShortcutReserved(e)) return;
      const key = e.key.toLowerCase();
      if (key === 'n') {
        e.preventDefault();
        onDialogChange(aspect);
      } else if (key === 'o') {
        e.preventDefault();
        void send({ type: 'open_work' });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [aspect, dialog, onDialogChange, send]);

  async function quickStart(customPrompt?: string) {
    if (creating) return;
    const promptText = (customPrompt ?? idea).trim();
    const title = deriveWorkTitle('', promptText);
    setCreating(true);
    try {
      const created = await send({
        type: 'create_work',
        title,
        aspectRatio: aspect,
        useDefaultLibrary: true,
      });
      if (!created) return;
      setIdea('');
      if (promptText) await send({ type: 'send_prompt', text: promptText });
    } finally {
      setCreating(false);
    }
  }

  const close = () => onDialogChange(null);
  return (
    <>
      <section className={s.launch} aria-labelledby="welcome-heading">
        <div className={s.hero}>
          <div className={s.heroCopy}>
            <h1 id="welcome-heading">会说话，就会做视频</h1>
            <p>
              说出你想做的片子或把素材交给 AI 导演。剪辑、配音、字幕和包装由导演来做，你只管审片。
            </p>
            <form
              className={s.heroQuickBox}
              onSubmit={(e) => {
                e.preventDefault();
                void quickStart();
              }}
            >
              <TextField
                type="text"
                className={s.heroQuickInput}
                aria-label="描述你想做的视频"
                value={idea}
                onChange={(e) => setIdea(e.target.value)}
                placeholder="想做什么视频？例如：把青岛海边素材剪成 30 秒 Vlog，配轻快音乐…"
              />
              <div className={s.heroQuickFooter}>
                <SegmentedControl<AspectRatio>
                  label="新建画幅比例"
                  value={aspect}
                  onChange={setAspect}
                  options={[
                    { value: '16:9', label: '16:9 横屏' },
                    { value: '9:16', label: '9:16 竖屏' },
                  ]}
                />
                <div className={s.heroQuickActions}>
                  <Button
                    type="button"
                    className={s.pill}
                    disabled={creating}
                    onClick={() => void quickStart('')}
                  >
                    空白进入
                  </Button>
                  <Button
                    type="submit"
                    className={s.start}
                    variant="primary"
                    title="自动保存到作品库并开始创作"
                    aria-keyshortcuts="Meta+N Control+N"
                    disabled={creating}
                  >
                    {creating ? '正在准备…' : '开始创作'}
                    <Icon icon={ArrowRight01Icon} size={15} />
                  </Button>
                </div>
              </div>
            </form>
            <div className={s.heroMetaRow}>
              <span className={s.saveNote}>
                自动保存至 {projectsDirectory || '默认作品库'}
                <button type="button" className={s.textLink} onClick={() => onDialogChange(aspect)}>
                  自定义标题或位置
                </button>
              </span>
              <div className={s.launchLinks}>
                <Button
                  className={s.pill}
                  size="sm"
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
                    <Button className={s.pill} size="sm" onClick={() => onDialogChange('course')}>
                      <Icon icon={PlusSignIcon} size={14} />
                      新建系列课程
                    </Button>
                    <Button
                      className={s.pill}
                      size="sm"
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
                        run: () => onDialogChange(aspect),
                      },
                      {
                        label: '新建系列课程',
                        icon: PlusSignIcon,
                        groupStart: true,
                        run: () => onDialogChange('course'),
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
          </div>
          <div className={s.heroArt} aria-hidden="true">
            <div className={s.heroScreen} />
            <div className={s.bubble} />
            <div className={s.reply} />
          </div>
        </div>
      </section>

      {dialog === 'course' ? (
        <CreateCourseDialog send={send} close={close} />
      ) : dialog ? (
        <Dialog title="新建作品" close={close}>
          <CreateWorkForm
            send={send}
            done={close}
            defaultAspectRatio={dialog}
            projectsDirectory={projectsDirectory}
          />
        </Dialog>
      ) : null}
    </>
  );
}
