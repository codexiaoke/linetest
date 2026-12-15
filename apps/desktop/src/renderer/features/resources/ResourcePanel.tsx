import { Button, Icon } from '../../shared/ui';
import { useEffect, useRef, useState } from 'react';
import {
  AudioWave01Icon,
  BlendIcon,
  GeometricShapes01Icon,
  Image02Icon,
  PanelLeftCloseIcon,
  SparklesIcon,
  StickyNote01Icon,
  SubtitleIcon,
} from '@hugeicons/core-free-icons';

import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { WorkView, ClipView, Send } from '../../shared/model';
import s from './ResourcePanel.module.css';
import { AssetsTab } from './AssetsTab';
import { AudioTab } from './AudioTab';
import { ComponentsTab } from './ComponentsTab';
import { EffectsTab } from './EffectsTab';
import { NotesTab } from './NotesTab';
import { SubtitlesTab } from './ScriptTab';
import { TransitionsTab } from './TransitionsTab';

/** 各资源分组共享当前作品投影、播放头、宿主命令与拍演示入口。 */
export interface ResourcePanelProps {
  view: WorkView;
  clip: ClipView | undefined;
  send: Send;
  tick: number;
  seek: (frame: number) => void;
  select: (id: string, frame: number) => void;
  importNotice?: string | undefined;
  assetAnalysis?: WorkbenchSnapshot['assetAnalysis'] | undefined;
  openRecognitionSettings?: (() => void) | undefined;
  onOpenCapture?: () => void;
  plugins?: WorkbenchSnapshot['plugins'];
  speechProfiles?: WorkbenchSnapshot['speechProfiles'];
  activeSpeechProfileId?: WorkbenchSnapshot['activeSpeechProfileId'];
}

const CREATIVE_GROUPS = [
  {
    name: '素材',
    example: '拖入时间轴，或点「引用」给导演',
    icon: Image02Icon,
    Panel: AssetsTab,
  },
  {
    name: '包装',
    example: '点击交给导演，或直接拖到时间轴',
    icon: GeometricShapes01Icon,
    Panel: ComponentsTab,
  },
  {
    name: '音频',
    example: '试听后拖入音轨，或点「选用」',
    icon: AudioWave01Icon,
    Panel: AudioTab,
  },
  {
    name: '字幕',
    example: '点「引用」让导演改字或换样式',
    icon: SubtitleIcon,
    Panel: SubtitlesTab,
  },
  {
    name: '调色',
    example: '点击交给导演，或拖到片段上',
    icon: SparklesIcon,
    Panel: EffectsTab,
  },
  {
    name: '转场',
    example: '点击交给导演，或拖到片段交界处',
    icon: BlendIcon,
    Panel: TransitionsTab,
  },
] as const;

const REVIEW_GROUP = { name: '审校', icon: StickyNote01Icon, Panel: NotesTab } as const;

type ResourceGroup = (typeof CREATIVE_GROUPS)[number] | typeof REVIEW_GROUP;

/** 抽屉默认收起且不占画布宽度，左侧 54px 轻轨直达六大创作分组（上）与审校批注（底）。 */
export function ResourcePanel({
  collapsed,
  onToggleCollapse,
  ...props
}: ResourcePanelProps & { collapsed: boolean; onToggleCollapse: () => void }) {
  const [tab, setTab] = useState<ResourceGroup>(CREATIVE_GROUPS[0]);
  const [dragging, setDragging] = useState(false);
  // 仅隐藏用户已看过的这一条导入提示，不改主进程快照。
  const [dismissedNotice, setDismissedNotice] = useState<string>();
  const sectionRef = useRef<HTMLElement>(null);
  const drawer = useRef<HTMLDivElement>(null);
  const { send } = props;
  useEffect(() => {
    // 系统拖入文件时阻止 Chromium 打开文件；已被右侧 AI 导演等内层投放区接管时不覆写 dropEffect。
    function drag(event: DragEvent) {
      const transfer = event.dataTransfer;
      if (!transfer || !Array.from(transfer.types).includes('Files')) return;
      if (
        event.defaultPrevented ||
        (typeof Element !== 'undefined' &&
          event.target instanceof Element &&
          Boolean(event.target.closest('#agent-sidebar')))
      ) {
        setDragging(false);
        return;
      }
      event.preventDefault();
      const inside =
        props.view.status === 'base' &&
        typeof Node !== 'undefined' &&
        event.target instanceof Node &&
        Boolean(sectionRef.current?.contains(event.target));
      transfer.dropEffect = inside ? 'copy' : 'none';
      setDragging(!!inside && event.type !== 'drop');
      if (!inside || event.type !== 'drop') return;
      const filePaths = Array.from(transfer.files, (file) => {
        try {
          return window.linetest.getPathForFile?.(file) ?? '';
        } catch {
          return '';
        }
      }).filter(Boolean);
      if (filePaths.length) void send({ type: 'import_asset', filePaths });
    }
    function leave(event: DragEvent) {
      if (
        !(event.relatedTarget instanceof Node) ||
        !sectionRef.current?.contains(event.relatedTarget)
      )
        setDragging(false);
    }
    window.addEventListener('dragenter', drag);
    window.addEventListener('dragover', drag);
    window.addEventListener('drop', drag);
    window.addEventListener('dragleave', leave);
    return () => {
      window.removeEventListener('dragenter', drag);
      window.removeEventListener('dragover', drag);
      window.removeEventListener('drop', drag);
      window.removeEventListener('dragleave', leave);
    };
  }, [props.view.status, send]);
  const activeButton = useRef<HTMLButtonElement>(null);
  const openNotes = props.view.work.annotations.filter((n) => n.status === 'open').length;
  const reviewHint = openNotes ? openNotes + ' 条批注待处理' : undefined;
  const renderRailButton = (group: ResourceGroup, count?: number) => (
    <Button
      key={group.name}
      ref={group === tab ? activeButton : undefined}
      className={s.railButton}
      aria-label={count && reviewHint ? group.name + '，' + reviewHint : group.name}
      aria-pressed={group === tab && !collapsed}
      aria-controls="resource-drawer"
      onClick={() => {
        if (collapsed || tab === group) onToggleCollapse();
        setTab(group);
      }}
    >
      <Icon icon={group.icon} size={17} />
      <span className={s.railLabel}>{group.name}</span>
      {count !== undefined && count > 0 && (
        <span className={s.railBadge} aria-hidden="true">
          {count > 99 ? '99+' : count}
        </span>
      )}
    </Button>
  );
  return (
    <section
      ref={sectionRef}
      className={s.resources}
      data-drop-active={(dragging && collapsed) || undefined}
      aria-label="资源与大纲"
    >
      <div className={s.rail} role="group" aria-label="资源类别">
        <div className={s.railMain}>{CREATIVE_GROUPS.map((group) => renderRailButton(group))}</div>
        <div className={s.railFooter}>
          {renderRailButton(REVIEW_GROUP, openNotes)}
          {reviewHint && (
            <span className={s.reviewHint} aria-hidden="true">
              {reviewHint}
            </span>
          )}
        </div>
      </div>
      <div ref={drawer} id="resource-drawer" className={s.drawer} hidden={collapsed}>
        {dragging && (
          <div role="status" className={s.dropTarget}>
            松开导入到素材库
          </div>
        )}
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
        {props.importNotice && props.importNotice !== dismissedNotice && (
          <div role="status" className={s.notice}>
            <span>{props.importNotice}</span>
            <Button
              size="xs"
              variant="ghost"
              aria-label="关闭提示"
              onClick={() => setDismissedNotice(props.importNotice)}
            >
              知道了
            </Button>
          </div>
        )}
        <div key={tab.name} className={s.resourceBody}>
          {'example' in tab && <p className={s.example}>{tab.example}</p>}
          <tab.Panel {...props} />
        </div>
      </div>
    </section>
  );
}
