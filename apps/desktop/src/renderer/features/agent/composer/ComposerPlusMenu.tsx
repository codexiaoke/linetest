import {
  AiBrain01Icon,
  CubeIcon,
  Delete02Icon,
  Folder01Icon,
  Image01Icon,
  TimelineIcon,
} from '@hugeicons/core-free-icons';
import type { AuthorizedFolderSummary } from '@linetest/contracts';
import { Button, Icon } from '../../../shared/ui';
import c from './ComposerPlusMenu.module.css';

/** 底部 `+` 按钮弹出的精简添加与授权目录管理菜单。 */
export function ComposerPlusMenu({
  onAssistant,
  authorizedFolders,
  onPickFiles,
  onPickFolder,
  onOpenSkills,
  onOpenSkillGallery,
  onOpenMentions,
  onRemoveFolder,
}: {
  onAssistant?: (() => void) | undefined;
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
        {onAssistant && (
          <button type="button" role="menuitem" className={c.menuItem} onClick={onAssistant}>
            <span className={c.menuIcon} aria-hidden="true">
              <Icon icon={AiBrain01Icon} size={14} />
            </span>
            <span className={c.menuCopy}>
              <span className={c.menuTitle}>启动智能体</span>
              <span className={c.menuDesc}>指定一个模型，单独交给它一项任务</span>
            </span>
          </button>
        )}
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
