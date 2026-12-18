import { GuidePicker, type TemplateChoice } from './guides/GuidePicker';
import styles from './CreateWorkForm.module.css';
import { useState } from 'react';
import type { AspectRatio, WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../model/workbench-view';
import { FieldLabel, TextArea, TextField } from './controls/Field';
import { Button } from './controls/Button';
import { Disclosure } from './overlays/Disclosure';
import { SegmentedControl } from './controls/SegmentedControl';
import s from '../styles/primitives.module.css';

/** 根据首句创意自动推导一个可读的默认标题，免去小白起名负担。 */
export function deriveWorkTitle(title: string, prompt: string): string {
  const cleanTitle = title.trim();
  if (cleanTitle) return cleanTitle;
  const firstLine = prompt
    .trim()
    .split(/[\r\n。！？!?]+/)
    .map((part) => part.trim())
    .find(Boolean);
  if (firstLine) {
    const compact = firstLine.replace(/^(?:帮我|请帮我|我想|我要|把|将)\s*/, '').trim();
    const picked = (compact || firstLine).slice(0, 18).trim();
    if (picked) return picked;
  }
  return '未命名作品';
}

type TemplateLibrary = Pick<WorkbenchSnapshot, 'creativeGuides' | 'templates'>;

function creationTemplates(snapshot?: TemplateLibrary, template?: TemplateChoice) {
  const legacy = template && 'directorNotes' in template ? template : undefined;
  const guide =
    template && 'body' in template
      ? snapshot?.creativeGuides.find((item) => item.id === template.id)
      : undefined;
  return {
    legacy,
    guide,
    guides: snapshot?.creativeGuides ?? [],
    blueprints: snapshot?.templates.blueprints,
  };
}

/** 首页与工具栏共用的新建作品表单；默认自动保存到默认作品库，不再每次弹窗选目录。 */
export function CreateWorkForm({
  send,
  done,
  defaultAspectRatio = '16:9',
  projectsDirectory,
  snapshot,
  initialTemplate,
}: {
  send: Send;
  done?: () => void;
  defaultAspectRatio?: AspectRatio;
  projectsDirectory?: string | undefined;
  snapshot?: TemplateLibrary;
  initialTemplate?: TemplateChoice | undefined;
}) {
  const [creating, setCreating] = useState(false);
  const [directory, setDirectory] = useState('');
  const [pickManually, setPickManually] = useState(false);
  const [aspect, setAspect] = useState<AspectRatio>(defaultAspectRatio);
  const [template, setTemplate] = useState(initialTemplate);
  const { legacy, guide, guides, blueprints } = creationTemplates(snapshot, template);
  const trimmedDir = directory.trim();
  const useDefaultLibrary = !trimmedDir && !pickManually;

  return (
    <form
      className={s.form + ' ' + styles.create}
      onSubmit={async (e) => {
        e.preventDefault();
        if (creating) return;
        setCreating(true);
        const fields = new FormData(e.currentTarget);
        const rawTitle = String(fields.get('title') ?? '');
        const prompt = String(fields.get('prompt') ?? '');
        const title = deriveWorkTitle(rawTitle, prompt);
        try {
          const created = await send({
            type: 'create_work',
            title,
            ...(trimmedDir
              ? { directory: trimmedDir }
              : useDefaultLibrary
                ? { useDefaultLibrary: true }
                : {}),
            aspectRatio: aspect,
            ...(guide && { guideId: guide.id }),
            ...(legacy && { blueprintId: legacy.id, styleKitId: legacy.defaultStyleKitId }),
          });
          if (!created) return;
          // 创建完成就关闭弹窗，首句发送失败由工作台统一提示。
          done?.();
          if (prompt.trim()) await send({ type: 'send_prompt', text: prompt });
        } finally {
          setCreating(false);
        }
      }}
    >
      <FieldLabel>
        作品名称
        <TextField name="title" autoFocus placeholder="未命名作品" />
      </FieldLabel>
      <div className={s.fieldGroup}>
        <span>成片画幅</span>
        <SegmentedControl
          label="新建作品画幅"
          value={aspect}
          onChange={setAspect}
          options={[
            { value: '16:9', label: '16:9 横屏' },
            { value: '9:16', label: '9:16 竖屏' },
          ]}
        />
      </div>
      <div className={s.fieldGroup}>
        <span>创作模板（选填）</span>
        <GuidePicker
          guides={guides}
          legacy={blueprints}
          send={send}
          active={guide ?? legacy}
          choose={async (item) => {
            setTemplate(item);
            if (item && 'directorNotes' in item) setAspect(item.defaultAspectRatio);
            return true;
          }}
        />
      </div>
      <FieldLabel>
        想做什么样的视频？（可选）
        <TextArea
          name="prompt"
          rows={2}
          placeholder={legacy?.examplePrompt ?? '比如，把海边拍的素材剪成 30 秒 Vlog，配轻快的音乐'}
        />
      </FieldLabel>
      <Disclosure
        title={
          pickManually ? '创建时选择文件夹' : trimmedDir ? '保存到指定文件夹' : '保存到默认作品库'
        }
      >
        <div className={s.form}>
          {projectsDirectory && (
            <small className={styles.path}>默认作品库 · {projectsDirectory}</small>
          )}
          <FieldLabel>
            指定保存路径（可选）
            <TextField
              name="directory"
              value={directory}
              onChange={(e) => {
                setDirectory(e.target.value);
                if (e.target.value.trim()) setPickManually(false);
              }}
              placeholder="留空默认保存在作品库，或填写自定义文件夹路径"
            />
          </FieldLabel>
          <Button
            type="button"
            size="sm"
            variant={pickManually ? 'primary' : 'subtle'}
            onClick={() => {
              setDirectory('');
              setPickManually((prev) => !prev);
            }}
          >
            {pickManually ? '改用默认作品库' : '创建时选择文件夹'}
          </Button>
        </div>
      </Disclosure>
      <Button type="submit" variant="primary" size="md" disabled={creating}>
        {creating ? '正在创建…' : pickManually ? '选择目录并创建' : '开始创作'}
      </Button>
    </form>
  );
}
