import { useEffect, useMemo, useRef, type RefObject } from 'react';
import {
  CubeIcon,
  Film02Icon,
  Message01Icon,
  Tick02Icon,
  TimelineIcon,
} from '@hugeicons/core-free-icons';
import { Icon } from '../../../shared/ui';
import type { ComposerSkillItem, MentionOption } from './composer-skills';
import { ProviderGlyph } from '../settings/ProviderGlyph';
import c from './ComposerPalette.module.css';

const SKILL_CATEGORY_LABELS: Record<ComposerSkillItem['category'], string> = {
  genre: '题材风格',
  capability: '专项能力',
  custom: '我的技能',
  acp: '当前智能体技能与指令',
};

const MENTION_GROUP_LABELS: Record<MentionOption['kind'], string> = {
  model: '模型',
  clip: '画面片段',
  asset: '作品素材',
  annotation: '待处理批注',
};

function SkillPaletteBody({
  skills,
  selectedSet,
  acpAgentName,
  activeIndex,
  listRef,
  onHoverIndex,
  onSelectSkill,
}: {
  skills: readonly ComposerSkillItem[];
  selectedSet: ReadonlySet<string>;
  acpAgentName: string | undefined;
  activeIndex: number;
  listRef: RefObject<HTMLDivElement | null>;
  onHoverIndex: (index: number) => void;
  onSelectSkill: (skill: ComposerSkillItem) => void;
}) {
  let runningIndex = -1;
  const grouped: { category: ComposerSkillItem['category']; items: ComposerSkillItem[] }[] = [];
  for (const category of ['genre', 'capability', 'custom', 'acp'] as const) {
    const items = skills.filter((s) => s.category === category);
    if (items.length > 0) grouped.push({ category, items });
  }

  return (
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
              const showSlug = skill.slug !== `$${skill.label}` && skill.slug !== `/${skill.label}`;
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
  );
}

function MentionPaletteBody({
  mentions,
  activeIndex,
  listRef,
  onHoverIndex,
  onSelectMention,
}: {
  mentions: readonly MentionOption[];
  activeIndex: number;
  listRef: RefObject<HTMLDivElement | null>;
  onHoverIndex: (index: number) => void;
  onSelectMention: (mention: MentionOption) => void;
}) {
  let mentionIndex = -1;
  const mentionGroups: { kind: MentionOption['kind']; items: MentionOption[] }[] = [];
  for (const kind of ['model', 'clip', 'asset', 'annotation'] as const) {
    const items = mentions.filter((m) => m.kind === kind);
    if (items.length > 0) mentionGroups.push({ kind, items });
  }

  return (
    <div ref={listRef} className={c.paletteList}>
      {mentionGroups.length === 0 ? (
        <div className={c.paletteEmpty}>没有匹配的模型或作品内容</div>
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
                  data-kind={item.kind}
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
                    {item.kind === 'model' ? (
                      <ProviderGlyph
                        id={item.target.id === 'codex' ? 'codex' : 'builtin'}
                        size={15}
                      />
                    ) : (
                      <Icon icon={icon} size={13} />
                    )}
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

  const hint = query ? `搜索「${query}」` : '↑↓ 选择 · Enter 确认';
  if (mode === 'skill') {
    return (
      <div className={c.commandPalette} role="listbox" aria-label="选择创作技能">
        <div className={c.paletteHead}>
          <span>创作技能与指令</span>
          <span className={c.paletteHint}>{hint}</span>
        </div>
        <SkillPaletteBody
          skills={skills}
          selectedSet={selectedSet}
          acpAgentName={acpAgentName}
          activeIndex={activeIndex}
          listRef={listRef}
          onHoverIndex={onHoverIndex}
          onSelectSkill={onSelectSkill}
        />
      </div>
    );
  }

  return (
    <div className={c.commandPalette} role="listbox" aria-label="点名模型或引用作品内容">
      <div className={c.paletteHead}>
        <span>点名或引用</span>
        <span className={c.paletteHint}>{hint}</span>
      </div>
      <MentionPaletteBody
        mentions={mentions}
        activeIndex={activeIndex}
        listRef={listRef}
        onHoverIndex={onHoverIndex}
        onSelectMention={onSelectMention}
      />
    </div>
  );
}
