import {
  Cancel01Icon,
  CubeIcon,
  File01Icon,
  Folder01Icon,
  Image01Icon,
  Note01Icon,
  PlusSignIcon,
} from '@hugeicons/core-free-icons';
import type { AuthorizedFolderSummary, ChatAttachmentTag, ChatSkillTag } from '@linetest/contracts';
import { Icon } from '../../../shared/ui';
import { formatFileBytes, type DraftAttachment } from './composer-skills';
import c from './ComposerAttachments.module.css';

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
