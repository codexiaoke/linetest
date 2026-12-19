import { GuideDetail } from './GuideDetail';
import { useState } from 'react';
import type { LibraryGuide } from '@linetest/contracts';
import type { Send } from '../../model/workbench-view';
import { Button } from '../controls/Button';
import { Dialog } from '../overlays/Dialog';
import { useGuideFilter } from './GuideFilter';
import { GuideEditor } from './GuideEditor';
import { GuideGallery } from './GuideGallery';
import s from './GuidePicker.module.css';

export type Panel =
  | 'gallery'
  | 'new'
  | { detail: LibraryGuide }
  | { copy: LibraryGuide }
  | { edit: LibraryGuide }
  | { remove: LibraryGuide };

export function guidePanelTitle(panel: Panel) {
  if (panel === 'gallery') return '选择创作模板';
  if (panel === 'new' || 'copy' in panel) return '新建模板';
  if ('detail' in panel) return '模板详情';
  if ('edit' in panel) return '编辑模板';
  return '从模板库删除';
}

export function guidePanelSize(panel: Panel) {
  if (typeof panel === 'string' || 'edit' in panel || 'copy' in panel) return 'gallery';
  if (
    typeof panel === 'object' &&
    'detail' in panel &&
    (panel.detail.cover || panel.detail.previewRevision !== undefined)
  )
    return 'gallery';
  return 'creation';
}

type Choices = {
  guides: readonly LibraryGuide[];
  active?: LibraryGuide | undefined;
  send: Send;
  back: () => void;
  choose: (guide?: LibraryGuide, prompt?: string) => Promise<boolean>;
};

/** 首页和工作台选择器各自只有一层弹窗。新建时直接在已有窗口中切换同样的内容。 */
export function GuideDialog({ initial, ...props }: Choices & { initial: Panel }) {
  const [panel, show] = useState(initial);
  return (
    <Dialog title={guidePanelTitle(panel)} size={guidePanelSize(panel)} close={props.back}>
      <GuidePanel
        {...props}
        panel={panel}
        show={show}
        origin={initial === 'gallery' ? 'work' : 'center'}
      />
    </Dialog>
  );
}

/** 工作台里的库管理不改已经保存的作品副本，创建中则及时清除已删条目的选择。 */
export function GuidePanel({
  panel,
  show,
  guides,
  active,
  send,
  back,
  choose,
  origin = 'creation',
}: Choices & {
  panel: Panel;
  show: (next: Panel) => void;
  origin?: 'creation' | 'center' | 'work';
}) {
  const filter = useGuideFilter();
  async function select(item?: LibraryGuide, prompt?: string) {
    if (await choose(item, prompt)) back();
  }
  if (panel === 'gallery') {
    return (
      <GuideGallery
        filter={filter}
        guides={guides}
        active={active}
        back={back}
        clear={() => select()}
        open={(detail) => show(detail ? { detail } : 'new')}
      />
    );
  }
  const fromCenter = origin === 'center';
  if (panel === 'new' || 'edit' in panel || 'copy' in panel) {
    const item = panel === 'new' ? undefined : 'edit' in panel ? panel.edit : panel.copy;
    return (
      <GuideEditor
        guides={guides}
        initial={item}
        editing={panel !== 'new' && 'edit' in panel}
        send={send}
        back={back}
        origin={origin}
        choose={choose}
        cancel={() => {
          if (item) show({ detail: item });
          else if (fromCenter) back();
          else show('gallery');
        }}
      />
    );
  }
  if ('detail' in panel) {
    return (
      <GuideDetail
        item={panel.detail}
        show={show}
        select={(prompt) => select(panel.detail, prompt)}
        fromCenter={fromCenter}
        back={fromCenter ? back : () => show('gallery')}
      />
    );
  }
  const item = panel.remove;
  async function confirmRemove() {
    if (!(await send({ type: 'delete_creative_guide', id: item.id }))) return;
    if (origin === 'creation' && active?.id === item.id) await choose();
    back();
  }
  return (
    <div className={s.stack}>
      <p>
        删除「{item.name}」{item.previewRevision !== undefined && '和它的样片'}
        ？已使用它的作品会保留原有内容。
      </p>
      <div className={s.actions}>
        <Button autoFocus onClick={() => show({ detail: item })}>
          取消
        </Button>
        <Button variant="danger" className={s.right} onClick={confirmRemove}>
          确认删除
        </Button>
      </div>
    </div>
  );
}
