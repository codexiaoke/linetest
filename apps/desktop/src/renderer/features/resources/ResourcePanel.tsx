import { Button, Icon, SegmentedControl } from '../../shared/ui';
import { useEffect, useRef, useState } from 'react';
import {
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

type InspirationKind = 'overlay' | 'audio' | 'effects' | 'transitions';

const INSPIRATION_OPTIONS: readonly { value: InspirationKind; label: string; example: string }[] = [
  {
    value: 'overlay',
    label: '包装',
    example: '想加片名、地点邮戳、要点卡？点「让导演用」，或直接说“开头加一个地点邮戳”。',
  },
  {
    value: 'audio',
    label: '配乐',
    example: '可先试听内置氛围底乐与音效，喜欢的点「让导演用」，人声出来会自动压低背景音乐。',
  },
  {
    value: 'effects',
    label: '调色',
    example: '想调色或突出画面重点？点「让导演用」，或告诉导演“全片用通透的胶片调色”。',
  },
  {
    value: 'transitions',
    label: '转场',
    example: '想让两段画面衔接更流畅？点「让导演用」，或说“第二段和第三段之间用甩镜转场”。',
  },
];

/** 将包装元素、配乐音效、调色特效与转场收口到同一「灵感」抽屉，减少左栏图标干扰。 */
function InspirationTab(props: ResourcePanelProps) {
  const [kind, setKind] = useState<InspirationKind>('overlay');
  const current = INSPIRATION_OPTIONS.find((item) => item.value === kind) ?? INSPIRATION_OPTIONS[0];
  return (
    <>
      <div className={s.subNav}>
        <SegmentedControl
          label="灵感分类"
          value={kind}
          onChange={setKind}
          options={INSPIRATION_OPTIONS.map(({ value, label }) => ({ value, label }))}
        />
      </div>
      {current && <p className={s.example}>{current.example}</p>}
      {kind === 'overlay' && <ComponentsTab />}
      {kind === 'audio' && <AudioTab {...props} />}
      {kind === 'effects' && <EffectsTab />}
      {kind === 'transitions' && <TransitionsTab />}
    </>
  );
}

const CREATIVE_GROUPS = [
  {
    name: '素材',
    example: '素材导入后会自动分析。想用哪段，点「引用」或直接告诉导演。',
    icon: Image02Icon,
    Panel: AssetsTab,
  },
  {
    name: '灵感',
    icon: SparklesIcon,
    Panel: InspirationTab,
  },
  {
    name: '字幕',
    example: '要改字、重新配音或换字幕样式，引用那一句告诉导演，例如“这句改成……”。',
    icon: SubtitleIcon,
    Panel: SubtitlesTab,
  },
] as const;

const REVIEW_GROUP = { name: '审校', icon: StickyNote01Icon, Panel: NotesTab } as const;

type ResourceGroup = (typeof CREATIVE_GROUPS)[number] | typeof REVIEW_GROUP;

/** 抽屉收起时保留当前分组和表单草稿，左侧导航轨分创作物料（上）与审校批注（底）。 */
export function ResourcePanel({
  collapsed,
  onToggleCollapse,
  ...props
}: ResourcePanelProps & { collapsed: boolean; onToggleCollapse: () => void }) {
  const [tab, setTab] = useState<ResourceGroup>(CREATIVE_GROUPS[0]);
  const [dragging, setDragging] = useState(false);
  // 仅隐藏用户已看过的这一条导入提示，不改主进程快照。
  const [dismissedNotice, setDismissedNotice] = useState<string>();
  const drawer = useRef<HTMLDivElement>(null);
  const { send } = props;
  useEffect(() => {
    // 系统拖入文件时阻止 Chromium 打开文件。只有资源抽屉接收释放，文本等其他拖动照常处理。
    function drag(event: DragEvent) {
      const transfer = event.dataTransfer;
      if (!transfer?.types.includes('Files')) return;
      event.preventDefault();
      const inside =
        props.view.status === 'base' &&
        !collapsed &&
        event.target instanceof Node &&
        drawer.current?.contains(event.target);
      transfer.dropEffect = inside ? 'copy' : 'none';
      setDragging(!!inside && event.type !== 'drop');
      if (!inside || event.type !== 'drop') return;
      const filePaths = Array.from(
        transfer.files,
        (file) => window.linetest.getPathForFile?.(file) ?? '',
      ).filter(Boolean);
      if (filePaths.length) void send({ type: 'import_asset', filePaths });
    }
    function leave(event: DragEvent) {
      if (!(event.relatedTarget instanceof Node) || !drawer.current?.contains(event.relatedTarget))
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
  }, [collapsed, props.view.status, send]);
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
    <section className={s.resources} aria-label="资源与大纲">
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
