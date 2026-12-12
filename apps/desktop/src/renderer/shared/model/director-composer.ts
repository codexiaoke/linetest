import { createContext } from 'react';
import type { PromptReference } from '@linetest/contracts';

/** 草稿只保存展示标签和对象标识；发送时宿主会重新取值。 */
export type DraftReference = PromptReference & { label: string };

/** 工作台各面板只提交引用或建议文字，输入框草稿和会话发送仍由导演面板管理。 */
export const DirectorComposerContext = createContext<{
  suggest: (text: string) => void;
  addReference: (ref: DraftReference) => void;
  setSelectionReferences: (refs: DraftReference[]) => void;
} | null>(null);
