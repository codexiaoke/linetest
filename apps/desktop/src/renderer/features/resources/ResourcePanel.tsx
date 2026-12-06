import { Button, Icon } from '../../shared/ui';
import { useRef, useState } from 'react';
import {
  FileScriptIcon,
  StickyNote01Icon,
  Layers01Icon,
  Image02Icon,
  PanelLeftCloseIcon,
} from '@hugeicons/core-free-icons';

import type { WorkView, ClipView, Send } from '../../shared/model';
import s from './ResourcePanel.module.css';
import { ComponentsTab } from './ComponentsTab';
import { useNarrationTasks } from './useNarrationTasks';
import { ScriptTab } from './ScriptTab';
import { AssetsTab } from './AssetsTab';
import { NotesTab } from './NotesTab';
/** 各资源分组共享当前作品投影、播放头和宿主命令入口。 */
export interface ResourcePanelProps {
  view: WorkView;
  clip: ClipView | undefined;
  send: Send;
  tick: number;
  seek: (frame: number) => void;
  select: (id: string, frame: number) => void;
}
const GROUPS = [
  { name: '组件', icon: Layers01Icon, Panel: ComponentsTab },
  { name: '脚本', icon: FileScriptIcon, Panel: ScriptTab },
  { name: '素材', icon: Image02Icon, Panel: AssetsTab },
  { name: '批注', icon: StickyNote01Icon, Panel: NotesTab },
] as const;

/** 抽屉收起时保留当前分组和表单草稿，左侧导航轨始终以图标加文字切换分组。 */
export function ResourcePanel({
  collapsed,
  onToggleCollapse,
  ...props
}: ResourcePanelProps & { collapsed: boolean; onToggleCollapse: () => void }) {
  const [tab, setTab] = useState<(typeof GROUPS)[number]>(GROUPS[0]);
  // 配音归属于当前作品，切换抽屉不会打断已经开始的逐句任务。
  const tasks = useNarrationTasks(props.send, props.view.status === 'base');
  const activeButton = useRef<HTMLButtonElement>(null);
  return (
    <section className={s.resources} aria-label="资源与大纲">
      <div className={s.rail} role="group" aria-label="资源类别">
        {GROUPS.map((group) => (
          <Button
            key={group.name}
            ref={group === tab ? activeButton : undefined}
            className={s.railButton}
            aria-label={group.name}
            aria-pressed={group === tab && !collapsed}
            aria-controls="resource-drawer"
            onClick={() => {
              if (collapsed || tab === group) onToggleCollapse();
              setTab(group);
            }}
          >
            <Icon icon={group.icon} size={18} />
            <span className={s.railLabel}>{group.name}</span>
          </Button>
        ))}
      </div>
      <div id="resource-drawer" className={s.drawer} hidden={collapsed}>
        <header>
          <h2>{tab.name}</h2>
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
          <tab.Panel {...props} tasks={tasks} />
        </div>
      </div>
    </section>
  );
}
