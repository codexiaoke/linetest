import { useState } from 'react';
import { GuideCategorySchema, type LibraryGuide } from '@linetest/contracts';
import { Button } from '../controls/Button';
import s from './GuideGallery.module.css';

type Category = '全部' | '我的模板' | NonNullable<LibraryGuide['category']>;
const categories: readonly Category[] = ['全部', ...GuideCategorySchema.options, '我的模板'];

function matches(guide: LibraryGuide, category: Category) {
  if (category === '全部') return true;
  return category === '我的模板' ? !guide.builtin : guide.category === category;
}

/** 分类与搜索取交集，计数跟随搜索。即使当前分类没有结果，仍可直接切换到其它分类。 */
export function filterGuides(guides: readonly LibraryGuide[], category: Category, query: string) {
  const term = query.trim().toLocaleLowerCase();
  const results = term
    ? guides.filter(({ name, description, body, category }) =>
        [name, description, body, category].some((text) =>
          text?.toLocaleLowerCase().includes(term),
        ),
      )
    : guides;
  const tabs = categories.filter(
    (key) => key === '全部' || guides.some((item) => matches(item, key)),
  );
  const current = tabs.includes(category) ? category : '全部';
  return {
    current,
    items: results.filter((item) => matches(item, current)),
    counts: tabs.map((key) => ({
      key,
      count: results.filter((item) => matches(item, key)).length,
    })),
  };
}

/** 同一次选用过程中保留筛选条件，查看详情或编辑底稿后返回原分类。 */
export function useGuideFilter() {
  const [category, select] = useState<Category>('全部');
  const [query, search] = useState('');
  return { category, select, query, search };
}

export function guideResults(
  guides: readonly LibraryGuide[],
  filter: ReturnType<typeof useGuideFilter>,
) {
  const searchable = guides.length > 12;
  const { query, search, category, select } = filter;
  const { items, current, counts } = filterGuides(guides, category, searchable ? query : '');
  const tabs = counts.length > 1 && (
    <div role="group" aria-label="按分类筛选模板" className={s.categories}>
      {counts.map(({ key, count }) => (
        <Button key={key} aria-pressed={key === current} onClick={() => select(key)}>
          {key}
          <span aria-hidden="true">{count}</span>
        </Button>
      ))}
    </div>
  );
  return { items, tabs, searchable, query, search };
}
