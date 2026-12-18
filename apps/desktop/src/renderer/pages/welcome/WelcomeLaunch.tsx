import { useEffect, useState, type RefObject } from 'react';
import { ArrowRight01Icon, Folder01Icon, SparklesIcon } from '@hugeicons/core-free-icons';
import type { AspectRatio } from '@linetest/contracts';
import type { Blueprint } from './BlueprintGallery';
import type { Send } from '../../shared/model';
import { Button, Icon, SegmentedControl, TextArea, isShortcutReserved } from '../../shared/ui';
import s from './WelcomeLaunch.module.css';

/** 当前创建弹窗；画幅值同时指定新建作品表单的初始选项。 */
export type WelcomeDialog = AspectRatio | 'course' | 'templates' | null;

const STARTER_IDEAS: readonly { readonly label: string; readonly prompt: string }[] = [
  {
    label: 'App 操作演示',
    prompt: '做一个 45 秒的 App 操作演示，教大家怎么关闭消息通知。每一步都放大显示要点击的按钮。',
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

/** 仅空库展示引导和可编辑示例，已有作品时为首屏留出续作空间。 */
export function WelcomeLaunch({
  send,
  hasRecent,
  blueprint,
  clearBlueprint,
  inputRef,
  aspect,
  onAspectChange,
  creating,
  onStart,
  dialog,
  onDialogChange,
  projectsDirectory,
}: {
  send: Send;
  hasRecent: boolean;
  blueprint: Blueprint | undefined;
  clearBlueprint: () => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  aspect: AspectRatio;
  onAspectChange: (aspect: AspectRatio) => void;
  creating: boolean;
  onStart: (prompt: string, blueprint?: Blueprint) => void;
  dialog: WelcomeDialog;
  onDialogChange: (dialog: WelcomeDialog) => void;
  projectsDirectory?: string | undefined;
}) {
  const [idea, setIdea] = useState('');
  useLaunchShortcuts(send, aspect, dialog, onDialogChange);
  return (
    <section className={s.launch} aria-label="新建作品">
      <div className={s.hero}>
        {!hasRecent && (
          <div className={s.heroHeader}>
            <h1>会说话，就会做视频</h1>
            <p>说出你想做的片子，剪辑、配音、字幕与包装交给 AI 导演。</p>
          </div>
        )}
        <form
          className={s.heroQuickBox}
          onSubmit={(e) => {
            e.preventDefault();
            onStart(idea, blueprint);
          }}
        >
          {blueprint && (
            <div>
              <Button
                size="xs"
                variant="subtle"
                aria-label={'清除模板 ' + blueprint.name}
                onClick={clearBlueprint}
              >
                {blueprint.name} ×
              </Button>
            </div>
          )}
          <TextArea
            ref={inputRef}
            rows={2}
            className={s.heroQuickInput}
            aria-label="描述你想做的视频"
            value={idea}
            onChange={(e) => setIdea(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                onStart(idea, blueprint);
              }
            }}
            placeholder={
              blueprint?.examplePrompt ?? '想做什么视频？比如，把海边拍的素材剪成 30 秒的旅行短片'
            }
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
                onClick={() => onDialogChange(aspect)}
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
                onClick={() => onStart('')}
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
        {!hasRecent && (
          <div className={s.starterRow} aria-label="灵感示例">
            {STARTER_IDEAS.map((item) => (
              <Button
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
              </Button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function useLaunchShortcuts(
  send: Send,
  aspect: AspectRatio,
  dialog: WelcomeDialog,
  onDialogChange: (next: WelcomeDialog) => void,
) {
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
}
