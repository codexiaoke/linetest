import type { LibraryGuide } from '@linetest/contracts';
import type { Send } from '../../model/workbench-view';
import { Button } from '../controls/Button';
import { GuideEditor } from './GuideEditor';
import s from './GuidePicker.module.css';

export type Panel = 'new' | { edit: LibraryGuide } | { remove: LibraryGuide };

export function guidePanelTitle(panel: Panel) {
  if (panel === 'new') return '写个模板';
  return 'edit' in panel ? '编辑模板' : '从模板库删除';
}

/** 作品创建中只改变尚未提交的选择。工作台里的库管理不改已经保存的作品快照。 */
export function GuidePanel({
  panel,
  send,
  back,
  choose,
  manage = false,
  selectedId,
}: {
  panel: Panel;
  send: Send;
  back: () => void;
  choose: (guide?: LibraryGuide) => Promise<boolean>;
  manage?: boolean;
  selectedId?: string | undefined;
}) {
  if (panel !== 'new' && 'remove' in panel) {
    const item = panel.remove;
    async function confirmRemove() {
      if (!(await send({ type: 'delete_creative_guide', id: item.id }))) return;
      if (!manage && selectedId === item.id) await choose();
      back();
    }
    return (
      <div className={s.stack}>
        <p>删除「{item.name}」？已使用它的作品会保留原有内容。</p>
        <div className={s.actions}>
          <Button autoFocus onClick={back}>
            取消
          </Button>
          <Button variant="danger" className={s.right} onClick={confirmRemove}>
            确认删除
          </Button>
        </div>
      </div>
    );
  }
  return (
    <GuideEditor
      item={panel === 'new' ? undefined : panel.edit}
      send={send}
      back={back}
      manage={manage}
      choose={choose}
    />
  );
}
