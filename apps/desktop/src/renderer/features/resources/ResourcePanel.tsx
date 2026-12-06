import { useState } from 'react';
import { Layers01Icon } from '@hugeicons/core-free-icons';
import { Icon } from '../../shared/ui';
import type { WorkView, ClipView, Send } from '../../shared/model/workbench-view';
import s from './ResourcePanel.module.css';
import ui from '../../shared/styles/primitives.module.css';
import { PrimitivesTab } from './PrimitivesTab';
import { OutlineTab } from './OutlineTab';
import { AssetsNotesTab } from './AssetsNotesTab';
export interface ResourcePanelProps {
  view: WorkView;
  clip: ClipView | undefined;
  send: Send;
  tick: number;
  select: (id: string, frame: number) => void;
}
/** 依据宿主轨道和解析区间显示大纲、命令库、素材授权与创作者批注。 */
export function ResourcePanel(props: ResourcePanelProps) {
  const [tab, setTab] = useState('大纲');
  return (
    <section className={s.resources} aria-label="资源与大纲">
      <header className={ui.panelHead}>
        <h2>
          <Icon icon={Layers01Icon} />
          资源与大纲
        </h2>
      </header>
      <nav className={s.tabs} aria-label="资源类别">
        {['大纲', '原语与效果', '素材与批注'].map((t) => (
          <button key={t} aria-pressed={t === tab} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </nav>
      <div className={s.resourceBody}>
        {tab === '大纲' ? (
          <OutlineTab {...props} />
        ) : tab === '原语与效果' ? (
          <PrimitivesTab {...props} />
        ) : (
          <AssetsNotesTab {...props} />
        )}
      </div>
    </section>
  );
}
