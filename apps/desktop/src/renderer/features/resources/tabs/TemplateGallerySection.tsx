import { TemplateThumbCard, type ComponentEntry } from '../components/TemplateThumbCard';
import { TemplatePackToolbar } from '../templates/TemplatePackToolbar';
import type { ResourcePanelProps } from '../model/types';
import s from '../components/GalleryCard.module.css';
import gallery from '../components/TemplateThumbCard.module.css';

const TITLES = {
  user: '我的模板',
  headline: '标题与章节',
  talking_head: '口播与人物',
  product: '数据与产品',
  vlog: '旅行与氛围',
  container: '素材容器',
  principle: '原理与图解',
  stage: '3D 与动效舞台',
} as const;

type GalleryGroup = keyof typeof TITLES;

const BASIC_GROUPS: readonly GalleryGroup[] = [
  'user',
  'headline',
  'talking_head',
  'product',
  'vlog',
  'container',
];
const ADVANCED_GROUPS: readonly GalleryGroup[] = ['principle', 'stage'];

const HEADLINE_IDS = new Set([
  'html_kinetic_headline',
  'html_halftone_poster',
  'html_quote_spotlight',
  'html_outro_cta_card',
]);
const VLOG_IDS = new Set([
  'overlay_vlog_title',
  'overlay_location_stamp',
  'overlay_letterbox_caption',
  'overlay_camera_rec',
  'overlay_polaroid_note',
]);

function groupOf(item: ComponentEntry): GalleryGroup {
  if (item.source === 'user') return 'user';
  if (item.category === 'principle') return 'principle';
  if (item.category === 'container') return 'container';
  if (HEADLINE_IDS.has(item.id) || item.category === 'kinetic') return 'headline';
  if (item.category === 'talking_head' || item.id === 'overlay_keyword_pop') return 'talking_head';
  if (VLOG_IDS.has(item.id) || item.category === 'vlog') return 'vlog';
  if (item.category === 'stage') return 'stage';
  return 'product';
}

/** 左侧画廊按创作意图分组展示活跃画件，自动隐藏退居历史兼容集的旧模板。 */
export function TemplateGallerySection({
  templates,
  templateNotice,
  view,
  send,
  onUseTemplateWithDirector,
  advanced = false,
}: Partial<ResourcePanelProps> & { advanced?: boolean }) {
  const editable = view?.status !== 'preview';
  const items = templates?.components.filter((item) => item.catalogTier !== 'legacy');
  const toolbar = !advanced && templates && send && (
    <TemplatePackToolbar templates={templates} send={send} templateNotice={templateNotice} />
  );
  if (!items?.length) {
    return toolbar ? <>{toolbar}</> : null;
  }
  const groups = advanced ? ADVANCED_GROUPS : BASIC_GROUPS;
  return (
    <>
      {toolbar}
      {groups.map((group) => {
        const entries = items.filter((item) => groupOf(item) === group);
        if (!entries.length) return null;
        return (
          <section key={group} className={s.section}>
            <h3>{TITLES[group]}</h3>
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
