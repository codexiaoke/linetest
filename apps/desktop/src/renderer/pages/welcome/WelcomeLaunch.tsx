import { useEffect, useRef, useState, type RefObject } from 'react';
import { ArrowRight01Icon, Folder01Icon, SparklesIcon } from '@hugeicons/core-free-icons';
import type { AspectRatio } from '@linetest/contracts';
import { CreateCourseDialog } from '../../features/course';
import type { Send } from '../../shared/model';
import {
  Button,
  CreateWorkForm,
  Dialog,
  Icon,
  SegmentedControl,
  TextArea,
  deriveWorkTitle,
  isShortcutReserved,
} from '../../shared/ui';
import s from './WelcomeLaunch.module.css';

/** 当前创建弹窗；画幅值同时指定新建作品表单的初始选项。 */
export type WelcomeDialog = AspectRatio | 'course' | null;

const STARTER_IDEAS: readonly { readonly label: string; readonly prompt: string }[] = [
  {
    label: '仿真应用演示',
    prompt:
      '做一个 45 秒的手机界面仿真避坑视频：揭秘 App 里 3 个默认开启的隐藏开关，重点按钮推近高亮。',
  },
  {
    label: '旅行 Vlog',
    prompt: '把海边拍的素材按节拍剪成 30 秒温暖胶片感 Vlog，加上地点邮戳和轻快配乐。',
  },
  {
    label: '口播精剪',
    prompt: '帮我把这段口播剪干净，去掉长气口和重复句，配上影院字幕和关键词弹卡。',
  },
  {
    label: '知识科普',
    prompt: '做一条 60 秒知识讲解视频，用生活反差问题开场，再用清晰图示把原理讲透。',
  },
];

function QuickStartForm({
  inputRef,
  idea,
  aspect,
  creating,
  projectsDirectory,
  onIdeaChange,
  onAspectChange,
  onCustomLocation,
  onQuickStart,
}: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  idea: string;
  aspect: AspectRatio;
  creating: boolean;
  projectsDirectory?: string | undefined;
  onIdeaChange: (next: string) => void;
  onAspectChange: (next: AspectRatio) => void;
  onCustomLocation: () => void;
  onQuickStart: (customPrompt?: string) => void;
}) {
  return (
    <form
      className={s.heroQuickBox}
      onSubmit={(e) => {
        e.preventDefault();
        onQuickStart();
      }}
    >
      <TextArea
        ref={inputRef}
        rows={2}
        className={s.heroQuickInput}
        aria-label="描述你想做的视频"
        value={idea}
        onChange={(e) => onIdeaChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            onQuickStart();
          }
        }}
        placeholder="想做什么视频？例如：做一个 45 秒的手机界面仿真演示，或者把海边素材剪成 Vlog…"
      />
      <div className={s.heroQuickFooter}>
        <div className={s.heroQuickLeft}>
          <SegmentedControl<AspectRatio>
            label="新建画幅比例"
            value={aspect}
            onChange={onAspectChange}
            options={[
              { value: '16:9', label: '16:9 横屏' },
              { value: '9:16', label: '9:16 竖屏' },
            ]}
          />
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className={s.locationBtn}
            title={`默认自动保存至 ${projectsDirectory || '默认作品库'}，点击自定义标题或路径`}
            onClick={onCustomLocation}
          >
            <Icon icon={Folder01Icon} size={13} />
            <span>自定义位置</span>
          </Button>
        </div>
        <div className={s.heroQuickActions}>
          <Button
            type="button"
            variant="ghost"
            className={s.ghostAction}
            disabled={creating}
            onClick={() => onQuickStart('')}
          >
            空白进入
          </Button>
          <Button
            type="submit"
            className={s.start}
            variant="primary"
            title={`自动保存至 ${projectsDirectory || '默认作品库'}并开始创作 (Enter)`}
            aria-keyshortcuts="Meta+N Control+N"
            disabled={creating}
          >
            {creating ? '正在准备…' : '开始创作'}
            <Icon icon={ArrowRight01Icon} size={14} />
          </Button>
        </div>
      </div>
    </form>
  );
}

/** 欢迎页 1 步直达创作区：居中悬浮输入卡与灵感起手词，回车即自动落盘作品库并发送首句。 */
export function WelcomeLaunch({
  send,
  dialog,
  onDialogChange,
  projectsDirectory,
}: {
  send: Send;
  dialog: WelcomeDialog;
  onDialogChange: (dialog: WelcomeDialog) => void;
  projectsDirectory?: string | undefined;
}) {
  const [idea, setIdea] = useState('');
  const [aspect, setAspect] = useState<AspectRatio>('16:9');
  const [creating, setCreating] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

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
          <div className={s.heroHeader}>
            <h1 id="welcome-heading">会说话，就会做视频</h1>
            <p>说出你想做的片子，剪辑、配音、字幕与包装交给 AI 导演。</p>
          </div>
          <QuickStartForm
            inputRef={inputRef}
            idea={idea}
            aspect={aspect}
            creating={creating}
            projectsDirectory={projectsDirectory}
            onIdeaChange={setIdea}
            onAspectChange={setAspect}
            onCustomLocation={() => onDialogChange(aspect)}
            onQuickStart={(prompt) => void quickStart(prompt)}
          />
          <div className={s.starterRow} aria-label="灵感示例">
            {STARTER_IDEAS.map((item) => (
              <button
                key={item.label}
                type="button"
                className={s.starterChip}
                onClick={() => {
                  setIdea(item.prompt);
                  inputRef.current?.focus();
                }}
              >
                <Icon icon={SparklesIcon} size={12} />
                <span>{item.label}</span>
              </button>
            ))}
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
