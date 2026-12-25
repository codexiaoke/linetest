import type { InlineModel } from '../../collaboration/names';
import type { VoiceNoteTarget } from '@linetest/contracts';
import type { ComposerSkillItem, DraftAttachment } from '../../composer/composer-skills';

/** 某个对话没发出去的输入框内容。技能存完整条目，还原时不依赖技能列表是否已经加载。 */
export interface SavedDraft {
  readonly text: string;
  readonly model?: InlineModel | undefined;
  readonly skills: readonly ComposerSkillItem[];
  readonly attachments: readonly DraftAttachment[];
  readonly voiceNote: VoiceNoteTarget | undefined;
  /** 文字里有语音转写；用户清空文字后语音位置随之作废，沿用输入框原有判断。 */
  readonly voiceDraft: boolean;
}

// 只留在渲染进程内存里：切换对话、进出设置页、折叠侧栏、换作品再回来都能找回；
// 刷新窗口或重启应用后不保留，因为附件里的整段文稿和图片数据不适合落盘。
const drafts = new Map<string, SavedDraft>();
// 长期使用会积累很多对话，只留最近离开的这些，最早的先丢。
const MAX_SAVED = 50;

export function draftKey(workId: string | undefined, conversationId: string | undefined): string {
  return `${workId ?? ''}\u0000${conversationId ?? ''}`;
}

/** 离开对话时存下草稿；空草稿直接删掉旧记录，免得回来时冒出已经清空或发出的内容。 */
export function saveDraft(key: string, draft: SavedDraft): void {
  drafts.delete(key);
  const empty =
    !draft.text.trim() &&
    draft.skills.length === 0 &&
    draft.attachments.length === 0 &&
    !draft.voiceNote;
  if (empty) return;
  drafts.set(key, draft);
  for (const oldest of drafts.keys()) {
    if (drafts.size <= MAX_SAVED) break;
    drafts.delete(oldest);
  }
}

/** 回到对话时取回草稿并移出存储；之后的修改由输入框持有，下次离开再重新存。 */
export function takeDraft(key: string): SavedDraft | undefined {
  const draft = drafts.get(key);
  drafts.delete(key);
  return draft;
}

/** 仅供测试复位模块状态。 */
export function clearSavedDrafts(): void {
  drafts.clear();
}
