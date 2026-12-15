import { useMemo, useState } from 'react';
import { Cancel01Icon, CubeIcon, Tick02Icon } from '@hugeicons/core-free-icons';
import { Button, Icon, TextField } from '../../../shared/ui';
import type { ComposerSkillItem } from './composer-skills';
import c from './SkillGalleryPopover.module.css';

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
          <div className={c.galleryEmpty}>没有匹配的技能</div>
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
