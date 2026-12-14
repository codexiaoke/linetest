import { useMemo } from 'react';
import {
  Cancel01Icon,
  Delete02Icon,
  Film02Icon,
  Folder01Icon,
  Image01Icon,
  Message01Icon,
  Note01Icon,
  PlusSignIcon,
  SparklesIcon,
  Tick02Icon,
  TimelineIcon,
} from '@hugeicons/core-free-icons';
import {
  TICKS_PER_SECOND,
  type AuthorizedFolderSummary,
  type ChatAttachmentTag,
  type ChatSkillTag,
  type DirectorSkillSummary,
  type PromptAttachment,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import type { DraftReference } from '../../shared/model';
import { Button, Icon } from '../../shared/ui';
import { reviewTime } from './review-labels';
import c from './ComposerMenus.module.css';

export type DraftAttachment = PromptAttachment & {
  readonly id: string;
  readonly previewUrl?: string;
};

export interface ComposerCommandTrigger {
  readonly mode: 'skill' | 'mention';
  readonly query: string;
  readonly start: number;
  readonly end: number;
}

export interface MentionOption {
  readonly key: string;
  readonly kind: 'asset' | 'clip' | 'annotation';
  readonly title: string;
  readonly subtitle: string;
  readonly ref: DraftReference;
}

const SKILL_CATEGORY_LABELS: Record<DirectorSkillSummary['category'], string> = {
  genre: '题材风格',
  capability: '专项能力',
  custom: '我的技能',
};

function formatFileBytes(bytes: number | undefined): string {
  if (bytes === undefined) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 从输入框当前文本与光标位置检测是否处于 `/`（技能）或 `@`（引用）触发态。 */
export function detectCommandTrigger(text: string, caret: number): ComposerCommandTrigger | null {
  const before = text.slice(0, caret);
  const match = /(^|[\s\n])([/@])([^\s/@\n]*)$/.exec(before);
  if (!match) return null;
  const symbol = match[2];
  const query = match[3] ?? '';
  const start = caret - query.length - 1;
  return {
    mode: symbol === '/' ? 'skill' : 'mention',
    query,
    start,
    end: caret,
  };
}

export function filterSkills(
  skills: readonly DirectorSkillSummary[],
  query: string,
): DirectorSkillSummary[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...skills];
  return skills.filter(
    (s) =>
      s.label.toLowerCase().includes(q) ||
      s.id.toLowerCase().includes(q) ||
      s.description.toLowerCase().includes(q),
  );
}

export function buildMentionOptions(
  view: WorkbenchSnapshot['view'],
  query: string,
): MentionOption[] {
  if (view.status === 'empty') return [];
  const q = query.trim().toLowerCase();
  const options: MentionOption[] = [];

  for (const asset of view.work.assets) {
    if (asset.kind !== 'video' && asset.kind !== 'image' && asset.kind !== 'audio') continue;
    const name = asset.location.path.split(/[\\/]/).at(-1) || '未命名素材';
    const kindLabel =
      asset.kind === 'video' ? '视频素材' : asset.kind === 'image' ? '图片素材' : '音频素材';
    const dur = asset.durationTicks !== undefined ? ` · ${reviewTime(asset.durationTicks)}` : '';
    if (!q || name.toLowerCase().includes(q) || kindLabel.includes(q)) {
      options.push({
        key: `asset:${asset.id}`,
        kind: 'asset',
        title: name,
        subtitle: `${kindLabel}${dur}`,
        ref: { kind: 'asset', assetId: asset.id, label: name },
      });
    }
  }

  const timingByClip = new Map(view.timeline.clips.map((t) => [t.clipId, t]));
  for (const track of view.work.tracks) {
    for (const clip of track.clips) {
      const timing = timingByClip.get(clip.id);
      const rangeText = timing
        ? `${reviewTime(timing.range.startTick)}–${reviewTime(timing.range.endTick)}`
        : '';
      const title = clip.title || '未命名片段';
      if (!q || title.toLowerCase().includes(q) || track.title.toLowerCase().includes(q)) {
        options.push({
          key: `clip:${clip.id}`,
          kind: 'clip',
          title,
          subtitle: [track.title, rangeText].filter(Boolean).join(' · '),
          ref: { kind: 'clip', clipId: clip.id, label: title },
        });
      }
    }
  }

  for (const note of view.work.annotations) {
    if (note.status !== 'open') continue;
    const sec = `${(note.atTick / TICKS_PER_SECOND).toFixed(1)}s`;
    if (!q || note.text.toLowerCase().includes(q)) {
      options.push({
        key: `annotation:${note.id}`,
        kind: 'annotation',
        title: note.text,
        subtitle: `待处理批注 · ${sec}`,
        ref: { kind: 'annotation', annotationId: note.id, label: note.text },
      });
    }
  }

  return options.slice(0, 20);
}

/** 底部 `+` 按钮弹出的精简添加与授权目录管理菜单。 */
export function ComposerPlusMenu({
  authorizedFolders,
  onPickFiles,
  onPickFolder,
  onOpenSkills,
  onOpenMentions,
  onRemoveFolder,
}: {
  authorizedFolders: readonly AuthorizedFolderSummary[];
  onPickFiles: () => void;
  onPickFolder: () => void;
  onOpenSkills: () => void;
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
        <button type="button" role="menuitem" className={c.menuItem} onClick={onOpenSkills}>
          <span className={c.menuIcon} aria-hidden="true">
            <Icon icon={SparklesIcon} size={14} />
          </span>
          <span className={c.menuCopy}>
            <span className={c.menuTitle}>选择创作技能</span>
            <span className={c.menuDesc}>指定题材流程、包装或自定义技能</span>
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
  mentions,
  activeIndex,
  onHoverIndex,
  onSelectSkill,
  onSelectMention,
}: {
  mode: 'skill' | 'mention';
  query: string;
  skills: readonly DirectorSkillSummary[];
  selectedSkillIds: readonly string[];
  mentions: readonly MentionOption[];
  activeIndex: number;
  onHoverIndex: (index: number) => void;
  onSelectSkill: (skill: DirectorSkillSummary) => void;
  onSelectMention: (mention: MentionOption) => void;
}) {
  const selectedSet = useMemo(() => new Set(selectedSkillIds), [selectedSkillIds]);

  if (mode === 'skill') {
    let runningIndex = -1;
    const grouped: { category: DirectorSkillSummary['category']; items: DirectorSkillSummary[] }[] =
      [];
    for (const category of ['genre', 'capability', 'custom'] as const) {
      const items = skills.filter((s) => s.category === category);
      if (items.length > 0) grouped.push({ category, items });
    }

    return (
      <div className={c.commandPalette} role="listbox" aria-label="选择创作技能">
        <div className={c.paletteHead}>
          <span>创作技能</span>
          <span className={c.paletteHint}>
            {query ? `搜索「${query}」` : '↑↓ 选择 · Enter 确认'}
          </span>
        </div>
        <div className={c.paletteList}>
          {grouped.length === 0 ? (
            <div className={c.paletteEmpty}>没有匹配的技能</div>
          ) : (
            grouped.map((group) => (
              <div key={group.category} className={c.paletteGroup}>
                <div className={c.paletteGroupLabel}>{SKILL_CATEGORY_LABELS[group.category]}</div>
                {group.items.map((skill) => {
                  runningIndex += 1;
                  const idx = runningIndex;
                  const highlighted = idx === activeIndex;
                  const chosen = selectedSet.has(skill.id);
                  return (
                    <button
                      key={skill.id}
                      type="button"
                      role="option"
                      aria-selected={highlighted}
                      className={c.paletteOption}
                      data-active={highlighted || undefined}
                      onMouseEnter={() => onHoverIndex(idx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        onSelectSkill(skill);
                      }}
                    >
                      <span className={c.paletteOptionIcon} aria-hidden="true">
                        <Icon icon={SparklesIcon} size={13} />
                      </span>
                      <span className={c.paletteOptionBody}>
                        <span className={c.paletteOptionTop}>
                          <span className={c.paletteOptionTitle}>{skill.label}</span>
                          <span className={c.paletteOptionSlug}>/{skill.id}</span>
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

  return (
    <div className={c.commandPalette} role="listbox" aria-label="引用作品内容">
      <div className={c.paletteHead}>
        <span>引用作品内容</span>
        <span className={c.paletteHint}>{query ? `搜索「${query}」` : '↑↓ 选择 · Enter 确认'}</span>
      </div>
      <div className={c.paletteList}>
        {mentions.length === 0 ? (
          <div className={c.paletteEmpty}>当前作品还没有可引用的素材或片段</div>
        ) : (
          mentions.map((item, idx) => {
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
          })
        )}
      </div>
    </div>
  );
}

/** 输入框顶部的统一附件条：已选技能、参考图（支持一键转正式素材）、参考文稿与已授权目录。 */
export function ComposerAttachmentStrip({
  skills,
  attachments,
  authorizedFolders,
  convertingId,
  onRemoveSkill,
  onRemoveAttachment,
  onConvertImageToAsset,
  onOpenFolderMenu,
}: {
  skills: readonly DirectorSkillSummary[];
  attachments: readonly DraftAttachment[];
  authorizedFolders: readonly AuthorizedFolderSummary[];
  convertingId: string | null;
  onRemoveSkill: (id: string) => void;
  onRemoveAttachment: (id: string) => void;
  onConvertImageToAsset: (att: Extract<DraftAttachment, { kind: 'image' }>) => void;
  onOpenFolderMenu: () => void;
}) {
  if (!skills.length && !attachments.length && !authorizedFolders.length) return null;

  return (
    <div className={c.strip} aria-label="已附带的技能、文件与授权目录">
      {skills.map((skill) => (
        <span key={`skill:${skill.id}`} className={c.skillChip} title={skill.description}>
          <Icon icon={SparklesIcon} size={12} />
          <span className={c.chipText}>/{skill.label}</span>
          <button
            type="button"
            className={c.chipClose}
            aria-label={`移除技能 ${skill.label}`}
            onClick={() => onRemoveSkill(skill.id)}
          >
            <Icon icon={Cancel01Icon} size={11} />
          </button>
        </span>
      ))}

      {attachments.map((att) =>
        att.kind === 'image' ? (
          <div key={att.id} className={c.imageChip} title={`${att.name} · 仅作视觉参考`}>
            {att.previewUrl && <img src={att.previewUrl} alt={att.name} className={c.imageThumb} />}
            <span className={c.imageMeta}>
              <span className={c.chipText}>{att.name}</span>
              <span className={c.chipSub}>参考图</span>
            </span>
            <button
              type="button"
              className={c.convertBtn}
              disabled={convertingId === att.id}
              title="转存为正式图片素材，方便导演放入时间轴"
              onClick={() => onConvertImageToAsset(att)}
            >
              {convertingId === att.id ? '转存中…' : '转为素材'}
            </button>
            <button
              type="button"
              className={c.chipClose}
              aria-label={`移除参考图 ${att.name}`}
              onClick={() => onRemoveAttachment(att.id)}
            >
              <Icon icon={Cancel01Icon} size={11} />
            </button>
          </div>
        ) : (
          <span key={att.id} className={c.docChip} title={`参考文稿：${att.name}`}>
            <Icon icon={Note01Icon} size={12} />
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
        ),
      )}

      {authorizedFolders.length > 0 && (
        <button
          type="button"
          className={c.folderPill}
          title="查看或管理已授权给导演的本地素材目录"
          onClick={onOpenFolderMenu}
        >
          <Icon icon={Folder01Icon} size={12} />
          <span>
            {authorizedFolders.length === 1 && authorizedFolders[0]
              ? `${authorizedFolders[0].name} (${authorizedFolders[0].mediaCount + authorizedFolders[0].docCount})`
              : `${authorizedFolders.length} 个素材目录`}
          </span>
        </button>
      )}
    </div>
  );
}

/** 历史用户气泡内展示已发送的 `/技能` 与 `参考图 / 文稿` 轻量标记。 */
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
        <span key={`s:${skill.id}`} className={c.bubbleSkillTag}>
          <Icon icon={SparklesIcon} size={11} />/{skill.label}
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
