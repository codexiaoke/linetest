import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Cancel01Icon,
  CubeIcon,
  Delete02Icon,
  File01Icon,
  Film02Icon,
  Folder01Icon,
  Image01Icon,
  Message01Icon,
  Note01Icon,
  PlusSignIcon,
  Tick02Icon,
  TimelineIcon,
} from '@hugeicons/core-free-icons';
import {
  TICKS_PER_SECOND,
  isHostAsset,
  type AcpAvailableCommand,
  type AuthorizedFolderSummary,
  type ChatAttachmentTag,
  type ChatSkillTag,
  type DirectorSkillSummary,
  type PromptAttachment,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import type { DraftReference } from '../../shared/model';
import { Button, Icon, TextField } from '../../shared/ui';
import { reviewTime } from './review-labels';
import c from './ComposerMenus.module.css';

export type DraftAttachment = PromptAttachment & {
  readonly id: string;
  readonly previewUrl?: string;
};

export interface ComposerCommandTrigger {
  readonly mode: 'skill' | 'mention';
  readonly symbol: '/' | '$' | '@';
  readonly query: string;
  readonly start: number;
  readonly end: number;
}

export type ComposerSkillItem = {
  readonly id: string;
  readonly label: string;
  readonly slug: string;
  readonly description: string;
  readonly category: 'genre' | 'capability' | 'custom' | 'acp';
};

export interface MentionOption {
  readonly key: string;
  readonly kind: 'asset' | 'clip' | 'annotation';
  readonly title: string;
  readonly subtitle: string;
  readonly ref: DraftReference;
}

const SKILL_CATEGORY_LABELS: Record<ComposerSkillItem['category'], string> = {
  genre: '题材风格',
  capability: '专项能力',
  custom: '我的技能',
  acp: '当前智能体技能与指令',
};

const APP_CONNECTOR_PREFIX = /^\$app-[0-9a-f]{16,}:/i;

/** 合并 Linetest 内置/自定义导演技能与当前 ACP 通道上报的原生技能和斜杠指令。 */
export function mergeComposerSkills(
  directorSkills: readonly DirectorSkillSummary[],
  acpCommands: readonly AcpAvailableCommand[] | undefined,
): ComposerSkillItem[] {
  const items: ComposerSkillItem[] = directorSkills.map((s) => ({
    id: s.id,
    label: s.label,
    slug: `/${s.id}`,
    description: s.description,
    category: s.category,
  }));
  if (acpCommands?.length) {
    const rank = (name: string) => {
      if (APP_CONNECTOR_PREFIX.test(name)) return 2;
      if (name.startsWith('$')) return 0;
      return 1;
    };
    const sorted = [...acpCommands].sort(
      (a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name),
    );
    for (const cmd of sorted) {
      const isAppConnector = APP_CONNECTOR_PREFIX.test(cmd.name);
      const isDollarSkill = cmd.name.startsWith('$');
      const displayLabel = isAppConnector
        ? cmd.name.replace(APP_CONNECTOR_PREFIX, '')
        : isDollarSkill
          ? cmd.name.slice(1)
          : cmd.name;
      const slug = isAppConnector
        ? 'App'
        : isDollarSkill || cmd.name.startsWith('/')
          ? cmd.name
          : `/${cmd.name}`;
      items.push({
        id: `acp:${cmd.name}`,
        label: displayLabel,
        slug,
        description:
          cmd.description || (cmd.inputHint ? `参数：${cmd.inputHint}` : '智能体原生技能/指令'),
        category: 'acp',
      });
    }
  }
  return items;
}

function formatFileBytes(bytes: number | undefined): string {
  if (bytes === undefined) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 从输入框当前文本与光标位置检测是否处于 `/` / `$`（技能）或 `@`（引用）触发态。 */
export function detectCommandTrigger(text: string, caret: number): ComposerCommandTrigger | null {
  const before = text.slice(0, caret);
  const match = /(^|[\s\n])([/@$])([^\s/@$\n]*)$/.exec(before);
  if (!match) return null;
  const symbol = match[2] as '/' | '$' | '@';
  const query = match[3] ?? '';
  const start = caret - query.length - 1;
  return {
    mode: symbol === '@' ? 'mention' : 'skill',
    symbol,
    query,
    start,
    end: caret,
  };
}

export function filterSkills(
  skills: readonly ComposerSkillItem[],
  query: string,
  symbol: '/' | '$' | '@' = '/',
): ComposerSkillItem[] {
  const q = query.trim().toLowerCase();
  const base =
    symbol === '$'
      ? skills.filter((s) => s.category === 'acp' && s.id.startsWith('acp:$'))
      : skills;
  if (!q) return [...base];
  return base.filter(
    (s) =>
      s.label.toLowerCase().includes(q) ||
      s.id.toLowerCase().includes(q) ||
      s.slug.toLowerCase().includes(q) ||
      s.description.toLowerCase().includes(q),
  );
}

export function buildMentionOptions(
  view: WorkbenchSnapshot['view'],
  query: string,
): MentionOption[] {
  if (view.status === 'empty') return [];
  const q = query.trim().toLowerCase();
  const clipOptions: MentionOption[] = [];
  const assetOptions: MentionOption[] = [];
  const noteOptions: MentionOption[] = [];

  const timingByClip = new Map(view.timeline.clips.map((t) => [t.clipId, t]));
  for (const track of view.work.tracks) {
    // 优先展示画面与叠加片段，过滤无标题的零碎音效/配音块以免淹没主画
    const isVisualTrack = track.kind === 'main' || track.kind === 'overlay';
    for (const clip of track.clips) {
      const title = clip.title || '未命名片段';
      if (!isVisualTrack && !q) continue;
      const timing = timingByClip.get(clip.id);
      const rangeText = timing
        ? `${reviewTime(timing.range.startTick)}–${reviewTime(timing.range.endTick)}`
        : '';
      if (!q || title.toLowerCase().includes(q) || track.title.toLowerCase().includes(q)) {
        clipOptions.push({
          key: `clip:${clip.id}`,
          kind: 'clip',
          title,
          subtitle: [track.title, rangeText].filter(Boolean).join(' · '),
          ref: { kind: 'clip', clipId: clip.id, label: title },
        });
      }
    }
  }

  for (const asset of view.work.assets) {
    if (asset.kind !== 'video' && asset.kind !== 'image' && asset.kind !== 'audio') continue;
    // 排除宿主自动合成的 tts-* / bgm-* / sfx-*，避免内部临时音轨淹没用户素材
    if (isHostAsset(asset)) continue;
    const name = asset.location.path.split(/[\\/]/).at(-1) || '未命名素材';
    const kindLabel =
      asset.kind === 'video' ? '视频素材' : asset.kind === 'image' ? '图片素材' : '音频素材';
    const dur = asset.durationTicks !== undefined ? ` · ${reviewTime(asset.durationTicks)}` : '';
    if (!q || name.toLowerCase().includes(q) || kindLabel.includes(q)) {
      assetOptions.push({
        key: `asset:${asset.id}`,
        kind: 'asset',
        title: name,
        subtitle: `${kindLabel}${dur}`,
        ref: { kind: 'asset', assetId: asset.id, label: name },
      });
    }
  }

  for (const note of view.work.annotations) {
    if (note.status !== 'open') continue;
    const sec = `${(note.atTick / TICKS_PER_SECOND).toFixed(1)}s`;
    if (!q || note.text.toLowerCase().includes(q)) {
      noteOptions.push({
        key: `annotation:${note.id}`,
        kind: 'annotation',
        title: note.text,
        subtitle: `待处理批注 · ${sec}`,
        ref: { kind: 'annotation', annotationId: note.id, label: note.text },
      });
    }
  }

  return [...clipOptions, ...assetOptions, ...noteOptions].slice(0, 24);
}

/** 底部 `+` 按钮弹出的精简添加与授权目录管理菜单。 */
export function ComposerPlusMenu({
  authorizedFolders,
  onPickFiles,
  onPickFolder,
  onOpenSkills,
  onOpenSkillGallery,
  onOpenMentions,
  onRemoveFolder,
}: {
  authorizedFolders: readonly AuthorizedFolderSummary[];
  onPickFiles: () => void;
  onPickFolder: () => void;
  onOpenSkills: () => void;
  onOpenSkillGallery?: () => void;
  onOpenMentions: () => void;
  onRemoveFolder: (folderId: string) => void;
}) {
  return (
    <div className={c.plusPopover} role="menu" aria-label="添加内容或技能">
      <div className={c.menuGroup}>
        <button type="button" role="menuitem" className={c.menuItem} onClick={onPickFiles}>
          <span className={c.menuIcon} aria-hidden="true">
            <Icon icon={Image01Icon} size={14} />
          </span>
          <span className={c.menuCopy}>
            <span className={c.menuTitle}>添加素材或文稿</span>
            <span className={c.menuDesc}>视频、图片、音频或 .md / .txt / .srt 文稿</span>
          </span>
        </button>
        <button type="button" role="menuitem" className={c.menuItem} onClick={onPickFolder}>
          <span className={c.menuIcon} aria-hidden="true">
            <Icon icon={Folder01Icon} size={14} />
          </span>
          <span className={c.menuCopy}>
            <span className={c.menuTitle}>关联素材文件夹</span>
            <span className={c.menuDesc}>授权导演直接浏览目录并按需挑片</span>
          </span>
        </button>
      </div>

      <div className={c.menuDivider} />

      <div className={c.menuGroup}>
        <button
          type="button"
          role="menuitem"
          className={c.menuItem}
          onClick={onOpenSkillGallery ?? onOpenSkills}
        >
          <span className={c.menuIcon} aria-hidden="true">
            <Icon icon={CubeIcon} size={14} />
          </span>
          <span className={c.menuCopy}>
            <span className={c.menuTitle}>浏览创作技能</span>
            <span className={c.menuDesc}>查看全部题材流程、包装与智能体技能</span>
          </span>
          <kbd className={c.kbd}>/</kbd>
        </button>
        <button type="button" role="menuitem" className={c.menuItem} onClick={onOpenMentions}>
          <span className={c.menuIcon} aria-hidden="true">
            <Icon icon={TimelineIcon} size={14} />
          </span>
          <span className={c.menuCopy}>
            <span className={c.menuTitle}>引用作品内容</span>
            <span className={c.menuDesc}>快速指向已有素材、片段或批注</span>
          </span>
          <kbd className={c.kbd}>@</kbd>
        </button>
      </div>

      {authorizedFolders.length > 0 && (
        <>
          <div className={c.menuDivider} />
          <div className={c.folderSection}>
            <div className={c.sectionHead}>已授权素材目录（{authorizedFolders.length}）</div>
            {authorizedFolders.map((folder) => {
              const counts = [
                folder.mediaCount > 0 ? `${folder.mediaCount} 媒体` : '',
                folder.docCount > 0 ? `${folder.docCount} 文稿` : '',
              ]
                .filter(Boolean)
                .join(' · ');
              return (
                <div key={folder.id} className={c.folderRow}>
                  <span className={c.folderIcon} aria-hidden="true">
                    <Icon icon={Folder01Icon} size={13} />
                  </span>
                  <span className={c.folderInfo}>
                    <span className={c.folderName} title={folder.name}>
                      {folder.name}
                    </span>
                    <span className={c.folderMeta}>
                      {folder.source === 'library' ? '全局素材库' : counts || '空目录'}
                      {folder.source === 'library' && counts ? ` · ${counts}` : ''}
                    </span>
                  </span>
                  {folder.source === 'work' && (
                    <Button
                      iconOnly
                      variant="ghost"
                      className={c.folderRemoveBtn}
                      aria-label={`取消关联目录 ${folder.name}`}
                      title="取消关联（不删除本地文件）"
                      onClick={() => onRemoveFolder(folder.id)}
                    >
                      <Icon icon={Delete02Icon} size={12} />
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

/** 浮在输入框正上方的 `/` 技能或 `@` 引用模糊检索命令面板（支持键盘上下与回车）。 */
export function ComposerCommandPalette({
  mode,
  query,
  skills,
  selectedSkillIds,
  acpAgentName,
  mentions,
  activeIndex,
  onHoverIndex,
  onSelectSkill,
  onSelectMention,
}: {
  mode: 'skill' | 'mention';
  query: string;
  skills: readonly ComposerSkillItem[];
  selectedSkillIds: readonly string[];
  acpAgentName?: string | undefined;
  mentions: readonly MentionOption[];
  activeIndex: number;
  onHoverIndex: (index: number) => void;
  onSelectSkill: (skill: ComposerSkillItem) => void;
  onSelectMention: (mention: MentionOption) => void;
}) {
  const selectedSet = useMemo(() => new Set(selectedSkillIds), [selectedSkillIds]);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    active?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, mode, query]);

  if (mode === 'skill') {
    let runningIndex = -1;
    const grouped: { category: ComposerSkillItem['category']; items: ComposerSkillItem[] }[] = [];
    for (const category of ['genre', 'capability', 'custom', 'acp'] as const) {
      const items = skills.filter((s) => s.category === category);
      if (items.length > 0) grouped.push({ category, items });
    }

    return (
      <div className={c.commandPalette} role="listbox" aria-label="选择创作技能">
        <div className={c.paletteHead}>
          <span>创作技能与指令</span>
          <span className={c.paletteHint}>
            {query ? `搜索「${query}」` : '↑↓ 选择 · Enter 确认'}
          </span>
        </div>
        <div ref={listRef} className={c.paletteList}>
          {grouped.length === 0 ? (
            <div className={c.paletteEmpty}>没有匹配的技能</div>
          ) : (
            grouped.map((group) => (
              <div key={group.category} className={c.paletteGroup}>
                <div className={c.paletteGroupLabel}>
                  {group.category === 'acp' && acpAgentName
                    ? `${acpAgentName} 技能与指令`
                    : SKILL_CATEGORY_LABELS[group.category]}
                </div>
                {group.items.map((skill) => {
                  runningIndex += 1;
                  const idx = runningIndex;
                  const highlighted = idx === activeIndex;
                  const chosen = selectedSet.has(skill.id);
                  const showSlug =
                    skill.slug !== `$${skill.label}` && skill.slug !== `/${skill.label}`;
                  return (
                    <button
                      key={skill.id}
                      type="button"
                      role="option"
                      aria-selected={highlighted}
                      className={c.paletteOption}
                      data-active={highlighted || undefined}
                      data-kind="skill"
                      onMouseEnter={() => onHoverIndex(idx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        onSelectSkill(skill);
                      }}
                    >
                      <span className={c.paletteOptionIcon} aria-hidden="true">
                        <Icon icon={CubeIcon} size={13} />
                      </span>
                      <span className={c.paletteOptionBody}>
                        <span className={c.paletteOptionTop}>
                          <span className={c.paletteOptionTitle}>{skill.label}</span>
                          {showSlug && <span className={c.paletteOptionSlug}>{skill.slug}</span>}
                        </span>
                        <span className={c.paletteOptionDesc}>{skill.description}</span>
                      </span>
                      {chosen && (
                        <span className={c.paletteCheck} aria-hidden="true">
                          <Icon icon={Tick02Icon} size={13} />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </div>
    );
  }

  const MENTION_GROUP_LABELS: Record<MentionOption['kind'], string> = {
    clip: '画面片段',
    asset: '作品素材',
    annotation: '待处理批注',
  };
  let mentionIndex = -1;
  const mentionGroups: { kind: MentionOption['kind']; items: MentionOption[] }[] = [];
  for (const kind of ['clip', 'asset', 'annotation'] as const) {
    const items = mentions.filter((m) => m.kind === kind);
    if (items.length > 0) mentionGroups.push({ kind, items });
  }

  return (
    <div className={c.commandPalette} role="listbox" aria-label="引用作品内容">
      <div className={c.paletteHead}>
        <span>引用作品内容</span>
        <span className={c.paletteHint}>{query ? `搜索「${query}」` : '↑↓ 选择 · Enter 确认'}</span>
      </div>
      <div ref={listRef} className={c.paletteList}>
        {mentionGroups.length === 0 ? (
          <div className={c.paletteEmpty}>当前作品还没有可引用的素材或片段</div>
        ) : (
          mentionGroups.map((group) => (
            <div key={group.kind} className={c.paletteGroup}>
              <div className={c.paletteGroupLabel}>{MENTION_GROUP_LABELS[group.kind]}</div>
              {group.items.map((item) => {
                mentionIndex += 1;
                const idx = mentionIndex;
                const highlighted = idx === activeIndex;
                const icon =
                  item.kind === 'asset'
                    ? Film02Icon
                    : item.kind === 'clip'
                      ? TimelineIcon
                      : Message01Icon;
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="option"
                    aria-selected={highlighted}
                    className={c.paletteOption}
                    data-active={highlighted || undefined}
                    onMouseEnter={() => onHoverIndex(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      onSelectMention(item);
                    }}
                  >
                    <span className={c.paletteOptionIcon} aria-hidden="true">
                      <Icon icon={icon} size={13} />
                    </span>
                    <span className={c.paletteOptionBody}>
                      <span className={c.paletteOptionTitle}>{item.title}</span>
                      <span className={c.paletteOptionDesc}>{item.subtitle}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

/** 输入框顶部的轻量附件条：参考图（支持一键转正式素材）、参考文稿与已授权目录（技能以内联令牌嵌入输入框正文）。 */
export function ComposerAttachmentStrip({
  attachments,
  authorizedFolders,
  convertingId,
  onRemoveAttachment,
  onConvertImageToAsset,
  onOpenFolderMenu,
  section = 'all',
}: {
  attachments: readonly DraftAttachment[];
  authorizedFolders: readonly AuthorizedFolderSummary[];
  convertingId: string | null;
  onRemoveAttachment: (id: string) => void;
  onConvertImageToAsset: (att: Extract<DraftAttachment, { kind: 'image' }>) => void;
  onOpenFolderMenu: () => void;
  /** 可拆分为纯缩略图行（images）与紧凑芯片项（chips），避免 56px 方图与 28px 标签混排错位。 */
  section?: 'all' | 'images' | 'chips';
}) {
  const imageAttachments =
    section === 'chips'
      ? []
      : attachments.filter(
          (att): att is Extract<DraftAttachment, { kind: 'image' }> => att.kind === 'image',
        );
  const docAttachments =
    section === 'images'
      ? []
      : attachments.filter(
          (att): att is Extract<DraftAttachment, { kind: 'document' }> => att.kind === 'document',
        );
  const folders = section === 'images' ? [] : authorizedFolders;

  if (!imageAttachments.length && !docAttachments.length && !folders.length) return null;

  const renderImages = () => (
    <div className={c.thumbRow} aria-label="已附带的参考图">
      {imageAttachments.map((att) => (
        <div key={att.id} className={c.imageChip} title={`${att.name} · 仅作视觉参考`}>
          {att.previewUrl ? (
            <img src={att.previewUrl} alt={att.name} className={c.imageThumb} />
          ) : (
            <span className={c.imageFallback}>
              <Icon icon={Image01Icon} size={16} />
              <span className={c.chipText}>{att.name}</span>
            </span>
          )}
          <button
            type="button"
            className={c.imageClose}
            aria-label={`移除参考图 ${att.name}`}
            onClick={() => onRemoveAttachment(att.id)}
          >
            <Icon icon={Cancel01Icon} size={11} />
          </button>
          <button
            type="button"
            className={c.convertBtn}
            disabled={convertingId === att.id}
            title="转存为正式图片素材，方便导演放入时间轴"
            onClick={() => onConvertImageToAsset(att)}
          >
            {convertingId === att.id ? '转存中…' : '转为素材'}
          </button>
        </div>
      ))}
    </div>
  );

  const renderChips = () => (
    <>
      {docAttachments.map((att) => (
        <span key={att.id} className={c.docChip} title={`参考文稿：${att.name}`}>
          <Icon icon={File01Icon} size={13} />
          <span className={c.chipText}>{att.name}</span>
          {att.bytes !== undefined && (
            <span className={c.chipSub}>{formatFileBytes(att.bytes)}</span>
          )}
          <button
            type="button"
            className={c.chipClose}
            aria-label={`移除文稿 ${att.name}`}
            onClick={() => onRemoveAttachment(att.id)}
          >
            <Icon icon={Cancel01Icon} size={11} />
          </button>
        </span>
      ))}
      {folders.length > 0 && (
        <button
          type="button"
          className={c.folderPill}
          title="查看或管理已授权给导演的本地素材目录"
          onClick={onOpenFolderMenu}
        >
          <Icon icon={Folder01Icon} size={13} />
          <span className={c.chipText}>
            {folders.length === 1 && folders[0]
              ? `${folders[0].name} (${folders[0].mediaCount + folders[0].docCount})`
              : `${folders.length} 个素材目录`}
          </span>
        </button>
      )}
    </>
  );

  if (section === 'images') return renderImages();
  if (section === 'chips') return renderChips();

  return (
    <div className={c.strip} aria-label="已附带的文件与授权目录">
      {imageAttachments.length > 0 && renderImages()}
      {(docAttachments.length > 0 || folders.length > 0) && (
        <div className={c.chipRow}>{renderChips()}</div>
      )}
    </div>
  );
}

/** 历史用户气泡内展示已发送的技能（内联紫罗兰立方体样式）与 `参考图 / 文稿` 轻量标记。 */
export function UserMessageTags({
  skills,
  attachments,
}: {
  skills?: readonly ChatSkillTag[] | undefined;
  attachments?: readonly ChatAttachmentTag[] | undefined;
}) {
  if (!skills?.length && !attachments?.length) return null;
  return (
    <div className={c.bubbleTags}>
      {skills?.map((skill) => (
        <span key={`s:${skill.id}`} className={c.bubbleSkillToken}>
          <Icon icon={CubeIcon} size={13} />
          <span>{skill.label}</span>
        </span>
      ))}
      {attachments?.map((att, idx) => (
        <span key={`a:${idx}:${att.name}`} className={c.bubbleAttTag}>
          <Icon icon={att.kind === 'image' ? Image01Icon : Note01Icon} size={11} />
          {att.name}
        </span>
      ))}
    </div>
  );
}

/** 可视化技能浏览浮层：按分类筛选与搜索全部 Linetest 与 ACP 通道技能，点击直接插入内联令牌。 */
export function SkillGalleryPopover({
  skills,
  selectedSkillIds,
  acpAgentName,
  onSelectSkill,
  onClose,
}: {
  skills: readonly ComposerSkillItem[];
  selectedSkillIds: readonly string[];
  acpAgentName?: string | undefined;
  onSelectSkill: (skill: ComposerSkillItem) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<'all' | 'director' | 'acp'>('all');
  const [query, setQuery] = useState('');
  const selectedSet = useMemo(() => new Set(selectedSkillIds), [selectedSkillIds]);
  const hasAcp = useMemo(() => skills.some((s) => s.category === 'acp'), [skills]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return skills
      .filter((s) => {
        if (tab === 'director' && s.category === 'acp') return false;
        if (tab === 'acp' && s.category !== 'acp') return false;
        if (!q) return true;
        return (
          s.label.toLowerCase().includes(q) ||
          s.slug.toLowerCase().includes(q) ||
          s.description.toLowerCase().includes(q)
        );
      })
      .slice(0, 48);
  }, [skills, tab, query]);

  return (
    <div className={c.galleryPopover} role="dialog" aria-label="浏览创作技能">
      <div className={c.galleryHead}>
        <span className={c.galleryTitle}>
          <Icon icon={CubeIcon} size={13} />
          <span>创作技能库</span>
        </span>
        <div className={c.galleryTabs} role="tablist" aria-label="技能分类">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'all'}
            className={c.galleryTab}
            data-active={tab === 'all' || undefined}
            onClick={() => setTab('all')}
          >
            全部
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'director'}
            className={c.galleryTab}
            data-active={tab === 'director' || undefined}
            onClick={() => setTab('director')}
          >
            导演技能
          </button>
          {hasAcp && (
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'acp'}
              className={c.galleryTab}
              data-active={tab === 'acp' || undefined}
              onClick={() => setTab('acp')}
            >
              {acpAgentName ?? '智能体'}
            </button>
          )}
        </div>
        <Button
          iconOnly
          variant="ghost"
          className={c.galleryClose}
          aria-label="关闭技能库"
          onClick={onClose}
        >
          <Icon icon={Cancel01Icon} size={12} />
        </Button>
      </div>
      <div className={c.gallerySearchWrap}>
        <TextField
          type="search"
          className={c.gallerySearch}
          placeholder="搜索技能名称或用途…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className={c.galleryGrid}>
        {visible.length === 0 ? (
          <div className={c.paletteEmpty}>没有匹配的技能</div>
        ) : (
          visible.map((skill) => {
            const chosen = selectedSet.has(skill.id);
            return (
              <button
                key={skill.id}
                type="button"
                className={c.galleryCard}
                data-selected={chosen || undefined}
                onClick={() => {
                  onSelectSkill(skill);
                  onClose();
                }}
              >
                <span className={c.galleryCardTop}>
                  <span className={c.galleryCardIcon} aria-hidden="true">
                    <Icon icon={CubeIcon} size={12} />
                  </span>
                  <span className={c.galleryCardTitle}>{skill.label}</span>
                  {chosen && <Icon icon={Tick02Icon} size={12} />}
                </span>
                <span className={c.galleryCardDesc}>{skill.description}</span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

/** 拖拽文件或文件夹进入右侧面板时显示的磨砂投放蒙层（参考 T3 Code WorkspaceFileDropOverlay）。 */
export function ComposerDropOverlay() {
  return (
    <div className={c.dropOverlay} aria-live="polite">
      <div className={c.dropPill}>
        <Icon icon={PlusSignIcon} size={15} />
        <span>松开添加素材、文稿或关联文件夹</span>
      </div>
    </div>
  );
}
