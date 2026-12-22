import { useEffect, useRef, useState } from 'react';
import { CreationOptions, CreationFooter } from './CreationOptions';
import { Dialog } from './overlays/Dialog';
import { TextArea } from './controls/Field';
import type { AspectRatio, DesktopRequest, LibraryGuide } from '@linetest/contracts';
import type { Send } from '../model/workbench-view';
import { GuidePicker } from './guides/GuidePicker';
import { GuidePanel, guidePanelTitle, guidePanelSize, type Panel } from './guides/GuidePanel';
import { deriveWorkTitle } from './work-title';
import s from './CreateWorkForm.module.css';

/** 新建和模板编辑共用一层弹窗。临时隐藏表单保留想法、手填名称、保存位置和画幅。 */
export function CreateWorkForm({
  send,
  done,
  projectsDirectory,
  guides = [],
  initialGuideId,
  initialPrompt = '',
}: {
  send: Send;
  done?: () => void;
  projectsDirectory?: string | undefined;
  guides?: readonly LibraryGuide[];
  initialGuideId?: string | undefined;
  initialPrompt?: string | undefined;
}) {
  const [creating, setCreating] = useState(false);
  const [prompt, setPrompt] = useState(initialPrompt);
  const [location, setLocation] = useState({ directory: '', pickManually: false });
  const { directory, pickManually } = location;
  const [chosenAspect, setAspect] = useState<AspectRatio>();
  const [guideId, setGuideId] = useState(initialGuideId);
  const [panel, show] = useState<Panel>();
  const idea = useRef<HTMLTextAreaElement>(null);
  // 只在表单被切换作品带走时恢复提交过的原文。主动关闭、修改或重提均放弃旧草稿。
  const draft = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => draft.current?.abort(), []);
  const guide = guides.find((item) => item.id === guideId);
  // 只有在用户尚未指定画幅时才跟随所选样片。
  const aspect = chosenAspect ?? guide?.design?.aspectRatio ?? '16:9';
  const trimmedDir = directory.trim();

  function back() {
    show(undefined);
    requestAnimationFrame(() => idea.current?.focus());
  }
  function close() {
    draft.current = undefined;
    done?.();
  }
  async function choose(item?: LibraryGuide) {
    setGuideId(item?.id);
    return true;
  }

  async function create(fields: FormData) {
    if (creating || panel) return;
    setCreating(true);
    const text = String(fields.get('prompt') ?? '');
    try {
      const request: DesktopRequest = {
        type: 'create_work',
        title: deriveWorkTitle(String(fields.get('title') ?? ''), text),
        ...(trimmedDir
          ? { directory: trimmedDir }
          : pickManually
            ? {}
            : { useDefaultLibrary: true }),
        aspectRatio: aspect,
        ...(guide && { guideId: guide.id }),
      };
      draft.current = text.trim() ? new AbortController() : undefined;
      const created = draft.current
        ? await send(request, { initialPrompt: text, formDetached: draft.current.signal })
        : await send(request);
      if (created) close();
    } finally {
      setCreating(false);
    }
  }

  return (
    <Dialog
      size={panel ? guidePanelSize(panel) : 'creation'}
      title={panel ? guidePanelTitle(panel) : '新建作品'}
      close={panel ? back : close}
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
          onChange={(event) => {
            draft.current = undefined;
            setPrompt(event.target.value);
          }}
          aria-label="想做什么样的视频？"
          placeholder="想做什么样的视频？比如，把海边的素材剪成 30 秒旅行短片。"
        />
        <CreationOptions
          aspect={aspect}
          setAspect={setAspect}
          location={location}
          setLocation={setLocation}
          projectsDirectory={projectsDirectory}
        >
          <GuidePicker send={send} active={guide} show={show} />
        </CreationOptions>
        <CreationFooter
          creating={creating}
          prompt={prompt}
          location={location}
          projectsDirectory={projectsDirectory}
        />
      </form>
      {panel && (
        <GuidePanel
          panel={panel}
          send={send}
          back={back}
          choose={choose}
          guides={guides}
          active={guide}
          show={show}
        />
      )}
    </Dialog>
  );
}
