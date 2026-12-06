import { Button, Icon } from '../../shared/ui';
import { useRef, useState } from 'react';
import {
  ListViewIcon,
  Layers01Icon,
  Image02Icon,
  PanelLeftCloseIcon,
} from '@hugeicons/core-free-icons';

import type { WorkView, ClipView, Send } from '../../shared/model';
import s from './ResourcePanel.module.css';
import { PrimitivesTab } from './PrimitivesTab';
import { OutlineTab } from './OutlineTab';
import { AssetsNotesTab } from './AssetsNotesTab';
/** 各资源分组共享当前作品投影、播放头和宿主命令入口。 */
export interface ResourcePanelProps {
  view: WorkView;
  clip: ClipView | undefined;
  send: Send;
  tick: number;
  select: (id: string, frame: number) => void;
}
const GROUPS = [
  { name: '大纲', icon: ListViewIcon },
  { name: '原语', icon: Layers01Icon },
  { name: '素材', icon: Image02Icon },
] as const;

/** 抽屉收起时保留当前分组和表单草稿，图标轨始终可用于切换分组。 */
export function ResourcePanel({
  collapsed,
  onToggleCollapse,
  ...props
}: ResourcePanelProps & { collapsed: boolean; onToggleCollapse: () => void }) {
  const [tab, setTab] = useState<(typeof GROUPS)[number]['name']>('大纲');
  const activeButton = useRef<HTMLButtonElement>(null);
  return (
    <section className={s.resources} aria-label="资源与大纲">
      <div className={s.rail} role="group" aria-label="资源类别">
        {GROUPS.map(({ name, icon }) => (
          <Button
            key={name}
            ref={name === tab ? activeButton : undefined}
            iconOnly
            title={name}
            aria-label={name}
            aria-pressed={name === tab && !collapsed}
            aria-controls="resource-drawer"
            onClick={() => {
              if (collapsed || tab === name) onToggleCollapse();
              setTab(name);
            }}
          >
            <Icon icon={icon} size={17} />
          </Button>
        ))}
      </div>
      <div id="resource-drawer" className={s.drawer} hidden={collapsed}>
        <header>
          <h2>{tab}</h2>
          <Button
            iconOnly
            aria-label="收起资源面板"
            title="收起资源面板"
            onClick={() => {
              activeButton.current?.focus();
              onToggleCollapse();
            }}
          >
            <Icon icon={PanelLeftCloseIcon} size={14} />
          </Button>
        </header>
        <div className={s.resourceBody}>
          {tab === '大纲' && <OutlineTab {...props} />}
          {tab === '原语' && <PrimitivesTab {...props} />}
          {tab === '素材' && <AssetsNotesTab {...props} />}
        </div>
      </div>
    </section>
  );
}
