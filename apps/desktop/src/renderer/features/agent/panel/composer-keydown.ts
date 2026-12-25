import { useCallback, type KeyboardEvent, type RefObject } from 'react';
import { MAX_PROMPT_SKILLS } from '@linetest/contracts';
import type {
  ComposerCommandTrigger,
  ComposerSkillItem,
  MentionOption,
} from '../composer/composer-skills';
import type { InlineSkillInputHandle } from '../composer/InlineSkillInput';
import type { useDirectorComposer } from '../composer/useDirectorComposer';

export interface ComposerKeyDownContext {
  readonly commandTrigger: ComposerCommandTrigger | null;
  readonly paletteLength: number;
  readonly paletteIndex: number;
  readonly filteredSkills: readonly ComposerSkillItem[];
  readonly filteredMentions: readonly MentionOption[];
  readonly isEmptyInput: boolean;
  readonly capturing: boolean;
  /** 仅在本轮可接收纯文字引导时提供，缺省时修饰键加回车与普通回车一致。 */
  readonly onSteer: (() => void) | undefined;
  readonly setPaletteIndex: (updater: (prev: number) => number) => void;
  readonly closePalette: () => void;
  readonly onSelectSkill: (skill: ComposerSkillItem) => void;
  readonly onSelectMention: (mention: MentionOption) => void;
  readonly onVoiceKeyDown: (e: KeyboardEvent) => void;
  readonly onRequestSubmit: () => void;
}

function handlePaletteKey(e: KeyboardEvent, ctx: ComposerKeyDownContext): boolean {
  const { commandTrigger, paletteLength, paletteIndex } = ctx;
  if (!commandTrigger) return false;
  if (e.key === 'Escape') {
    e.preventDefault();
    ctx.closePalette();
    return true;
  }
  if (paletteLength <= 0) return false;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    ctx.setPaletteIndex((i) => (i + 1) % paletteLength);
    return true;
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    ctx.setPaletteIndex((i) => (i - 1 + paletteLength) % paletteLength);
    return true;
  }
  if (e.key === 'Enter' || e.key === 'Tab') {
    e.preventDefault();
    const clamped = Math.min(paletteIndex, paletteLength - 1);
    if (commandTrigger.mode === 'skill') {
      const picked = ctx.filteredSkills[clamped];
      if (picked) ctx.onSelectSkill(picked);
    } else {
      const picked = ctx.filteredMentions[clamped];
      if (picked) ctx.onSelectMention(picked);
    }
    return true;
  }
  return false;
}

/** 处理输入框键盘快捷键：命令浮层上下选择、空格按住说话、Enter 提交与 ⌘/Ctrl+Enter 引导。 */
export function handleComposerKeyDown(e: KeyboardEvent, ctx: ComposerKeyDownContext): void {
  if (e.nativeEvent.isComposing || (e.key === 'Tab' && e.shiftKey)) return;
  if (handlePaletteKey(e, ctx)) return;
  if (ctx.isEmptyInput && !ctx.capturing) ctx.onVoiceKeyDown(e);
  if ((e.key === 'Enter' && !e.shiftKey) || ((e.ctrlKey || e.metaKey) && e.key === 'Enter')) {
    e.preventDefault();
    if ((e.ctrlKey || e.metaKey) && ctx.onSteer) ctx.onSteer();
    else ctx.onRequestSubmit();
  }
}

/** 管理 `/` 技能、`@` 引用选择与加号菜单快速唤起逻辑。 */
export function useCommandPickers(opts: {
  draft: string;
  selectedSkillIds: readonly string[];
  commandTrigger: ComposerCommandTrigger | null;
  composer: ReturnType<typeof useDirectorComposer> | undefined;
  composerInputRef: RefObject<InlineSkillInputHandle | null>;
  setComposerNotice: (notice: string | null) => void;
  setCommandTrigger: (trigger: ComposerCommandTrigger | null) => void;
  setPlusOpen: (open: boolean) => void;
  setPaletteIndex: (index: number) => void;
}) {
  const {
    draft,
    selectedSkillIds,
    commandTrigger,
    composer,
    composerInputRef,
    setComposerNotice,
    setCommandTrigger,
    setPlusOpen,
    setPaletteIndex,
  } = opts;

  const handleSelectSkill = useCallback(
    (skill: ComposerSkillItem) => {
      if (!selectedSkillIds.includes(skill.id) && selectedSkillIds.length >= MAX_PROMPT_SKILLS) {
        setComposerNotice(`单轮最多指定 ${MAX_PROMPT_SKILLS} 个技能`);
        setCommandTrigger(null);
        composerInputRef.current?.focus();
        return;
      }
      const replaceChars = commandTrigger ? commandTrigger.end - commandTrigger.start : 0;
      setCommandTrigger(null);
      composerInputRef.current?.insertSkill(skill, replaceChars);
    },
    [commandTrigger, selectedSkillIds, setComposerNotice, setCommandTrigger, composerInputRef],
  );

  const handleSelectMention = useCallback(
    (mention: MentionOption) => {
      const replaceChars = commandTrigger ? commandTrigger.end - commandTrigger.start : 0;
      setCommandTrigger(null);
      if (mention.kind === 'model') {
        composerInputRef.current?.insertModel(
          { id: mention.target.id, label: mention.title },
          replaceChars,
        );
        return;
      }
      composer?.api.addReference(mention.ref);
      if (replaceChars > 0) composerInputRef.current?.replaceBeforeCaret(replaceChars, '');
      else composerInputRef.current?.focus();
    },
    [composer, commandTrigger, setCommandTrigger, composerInputRef],
  );

  const openTriggerFromPlus = useCallback(
    (mode: 'skill' | 'mention') => {
      setPlusOpen(false);
      const symbol: '/' | '@' = mode === 'skill' ? '/' : '@';
      const prefix = draft && !/\s$/.test(draft) ? ` ${symbol}` : symbol;
      setPaletteIndex(0);
      composerInputRef.current?.replaceBeforeCaret(0, prefix);
    },
    [draft, setPlusOpen, setPaletteIndex, composerInputRef],
  );

  return { handleSelectSkill, handleSelectMention, openTriggerFromPlus };
}
