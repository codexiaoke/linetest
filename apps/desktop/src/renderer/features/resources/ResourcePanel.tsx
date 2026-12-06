import { SegmentedControl } from '../../shared/ui';
import { useState } from 'react';

import type { WorkView, ClipView, Send } from '../../shared/model';
import s from './ResourcePanel.module.css';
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
      <header className={s.tabs}>
        <SegmentedControl
          label="资源类别"
          value={tab}
          onChange={setTab}
          options={['大纲', '原语', '素材'].map((value) => ({ value, label: value }))}
        />
      </header>
      <div className={s.resourceBody}>
        {tab === '大纲' ? (
          <OutlineTab {...props} />
        ) : tab === '原语' ? (
          <PrimitivesTab {...props} />
        ) : (
          <AssetsNotesTab {...props} />
        )}
      </div>
    </section>
  );
}
