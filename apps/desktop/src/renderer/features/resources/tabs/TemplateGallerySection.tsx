import { SCENE_TEMPLATE_CATALOG, type SceneTemplateCategory } from '@linetest/contracts';
import { GalleryCard } from '../components/GalleryCard';
import { SceneTemplatePreviewIcon } from '../components/SceneTemplatePreviewIcon';
import { TemplateThumbCard, type ComponentEntry } from '../components/TemplateThumbCard';
import { TemplatePackToolbar } from '../templates/TemplatePackToolbar';
import type { ResourcePanelProps } from '../model/types';
import s from '../components/GalleryCard.module.css';
import gallery from '../components/TemplateThumbCard.module.css';

const titles = {
  user: '我的模板',
  html: '潮流 HTML 画件',
  overlay: '实拍透明包装',
  data: '数据、产品与容器',
  stage: '3D 与动效舞台',
  principle: '原理模板',
} as const;
const basic = ['user', 'html', 'overlay', 'data'] as const;
const advancedGroups = ['stage', 'principle'] as const;

function groupOf(item: ComponentEntry) {
  if (item.source === 'user') return 'user';
  if (item.runtime === 'html' && !item.legacySceneTemplateId) return 'html';
  if (item.category === 'overlay' || item.category === 'stage' || item.category === 'principle')
    return item.category;
  return 'data';
}

function LegacyGroup({
  category,
  editable,
}: {
  category: SceneTemplateCategory;
  editable: boolean;
}) {
  const items = SCENE_TEMPLATE_CATALOG.filter((t) => t.category === category);
  return (
    <div className={s.section}>
      <h3>{titles[category]}</h3>
      <div className={s.library}>
        {items.map((item) => (
          <GalleryCard
            key={item.id}
            kind={item.id}
            label={item.label}
            description={item.description}
            dragPayload={
              editable
                ? {
                    kind: 'scene_template',
                    templateId: item.id,
                    preferredTrackKind: category === 'overlay' ? 'overlay' : 'main',
                    durationTicks: item.durationTicks,
                  }
                : undefined
            }
          >
            <SceneTemplatePreviewIcon kind={item.id} />
          </GalleryCard>
        ))}
      </div>
    </div>
  );
}

/** 目录是展示范围的唯一依据。旧入口仅在整份画件目录为空时出现，避免重复。 */
export function TemplateGallerySection({
  templates,
  templateNotice,
  view,
  send,
  onUseTemplateWithDirector,
  advanced = false,
}: Partial<ResourcePanelProps> & { advanced?: boolean }) {
  const editable = view?.status !== 'preview';
  const items = templates?.components;
  const toolbar = !advanced && templates && send && (
    <TemplatePackToolbar templates={templates} send={send} templateNotice={templateNotice} />
  );
  if (!items?.length) {
    return advanced ? (
      advancedGroups.map((category) => (
        <LegacyGroup key={category} category={category} editable={editable} />
      ))
    ) : (
      <>
        {toolbar}
        <LegacyGroup category="overlay" editable={editable} />
      </>
    );
  }
  const groups = advanced ? advancedGroups : basic;
  return (
    <>
      {toolbar}
      {groups.map((group) => {
        const entries = items.filter((item) => groupOf(item) === group);
        if (!entries.length) return null;
        return (
          <section key={group} className={s.section}>
            <h3>{titles[group]}</h3>
            <div className={gallery.grid}>
              {entries.map((item) => (
                <TemplateThumbCard
                  key={item.id}
                  item={item}
                  editable={editable}
                  send={send}
                  suggest={onUseTemplateWithDirector}
                />
              ))}
            </div>
          </section>
        );
      })}
    </>
  );
}
