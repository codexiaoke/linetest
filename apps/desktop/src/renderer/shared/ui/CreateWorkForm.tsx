import { useRef, useState } from 'react';
import { CreationOptions, CreationFooter } from './CreationOptions';
import { Dialog } from './overlays/Dialog';
import { TextArea } from './controls/Field';
import type { AspectRatio, WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../model/workbench-view';
import { GuidePicker, type TemplateChoice } from './guides/GuidePicker';
import { GuidePanel, guidePanelTitle, type Panel } from './guides/GuidePanel';
import { deriveWorkTitle } from './work-title';
import s from './CreateWorkForm.module.css';

type TemplateLibrary = Pick<WorkbenchSnapshot, 'creativeGuides' | 'templates'>;

function creationTemplates(snapshot?: TemplateLibrary, template?: TemplateChoice) {
  const legacy = template && 'directorNotes' in template ? template : undefined;
  const guides = snapshot?.creativeGuides ?? [];
  const guide =
    template && 'body' in template ? guides.find((item) => item.id === template.id) : undefined;
  return { legacy, guides, guide };
}

/** 新建和模板编辑共用一层弹窗。临时隐藏表单保留想法、手填名称、保存位置和画幅。 */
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
  const [prompt, setPrompt] = useState('');
  const [location, setLocation] = useState({ directory: '', pickManually: false });
  const { directory, pickManually } = location;
  const [aspect, setAspect] = useState(defaultAspectRatio);
  const [template, setTemplate] = useState(initialTemplate);
  const [panel, show] = useState<Panel>();
  const idea = useRef<HTMLTextAreaElement>(null);
  const { legacy, guides, guide } = creationTemplates(snapshot, template);
  const trimmedDir = directory.trim();

  function back() {
    show(undefined);
    requestAnimationFrame(() => idea.current?.focus());
  }
  async function choose(item?: TemplateChoice) {
    setTemplate(item);
    if (item && 'directorNotes' in item) setAspect(item.defaultAspectRatio);
    return true;
  }

  async function create(fields: FormData) {
    if (creating || panel) return;
    setCreating(true);
    const text = String(fields.get('prompt') ?? '');
    try {
      const created = await send({
        type: 'create_work',
        title: deriveWorkTitle(String(fields.get('title') ?? ''), text),
        ...(trimmedDir
          ? { directory: trimmedDir }
          : pickManually
            ? {}
            : { useDefaultLibrary: true }),
        aspectRatio: aspect,
        ...(guide && { guideId: guide.id }),
        ...(legacy && { blueprintId: legacy.id, styleKitId: legacy.defaultStyleKitId }),
      });
      if (!created) return;
      // 创建成功才离开弹窗；首句发送失败由工作台统一提示。
      done?.();
      if (text.trim()) await send({ type: 'send_prompt', text });
    } finally {
      setCreating(false);
    }
  }

  return (
    <Dialog
      size="creation"
      title={panel ? guidePanelTitle(panel) : '新建作品'}
      close={() => (panel ? back() : done?.())}
    >
      <form
        className={s.create}
        hidden={!!panel}
        onSubmit={(e) => {
          e.preventDefault();
          return create(new FormData(e.currentTarget));
        }}
        onKeyDown={(event) => {
          if (
            event.key !== 'Enter' ||
            !(event.metaKey || event.ctrlKey) ||
            event.nativeEvent.isComposing ||
            event.repeat ||
            (event.target instanceof HTMLElement && event.target.closest('[popover]'))
          )
            return;
          event.preventDefault();
          event.currentTarget.requestSubmit();
        }}
      >
        <TextArea
          ref={idea}
          className={s.idea}
          autoFocus
          name="prompt"
          rows={4}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          aria-label="想做什么样的视频？"
          placeholder={
            legacy?.examplePrompt ?? '想做什么样的视频？比如，把海边的素材剪成 30 秒旅行短片。'
          }
        />
        <CreationOptions
          aspect={aspect}
          setAspect={setAspect}
          location={location}
          setLocation={setLocation}
          projectsDirectory={projectsDirectory}
        >
          <GuidePicker
            guides={guides}
            legacy={snapshot?.templates.blueprints}
            send={send}
            active={guide ?? legacy}
            choose={choose}
            show={show}
          />
        </CreationOptions>
        <CreationFooter
          creating={creating}
          prompt={prompt}
          location={location}
          projectsDirectory={projectsDirectory}
        />
      </form>
      {panel && (
        <GuidePanel panel={panel} send={send} back={back} choose={choose} selectedId={guide?.id} />
      )}
    </Dialog>
  );
}
