import { useState } from 'react';
import { findBuiltinStyleKit, type WorkbenchSnapshot } from '@linetest/contracts';
import { Badge, Button, SegmentedControl } from '../../shared/ui';
import s from './BlueprintGallery.module.css';

type Catalog = WorkbenchSnapshot['templates'];
export type Blueprint = Catalog['blueprints'][number];
type Kit = Catalog['styleKits'][number];
const genres = [
  { value: 'all', label: '全部' },
  { value: 'kinetic', label: '动感视觉' },
  { value: 'talking_head', label: '口播' },
  { value: 'product_demo', label: '产品演示' },
  { value: 'explainer', label: '原理讲解' },
  { value: 'vlog', label: '旅行 Vlog' },
  { value: 'news', label: '资讯观点' },
] as const;

function BlueprintPreview({ item, kit }: { item: Blueprint; kit: Kit | undefined }) {
  const palette = kit?.palettePreview;
  return (
    <div
      className={s.preview}
      style={{ backgroundColor: palette?.background, color: palette?.foreground }}
    >
      {item.thumbnailDataUrl ? (
        <img src={item.thumbnailDataUrl} alt={item.name + '首帧'} loading="lazy" />
      ) : (
        <div className={s.sample} style={{ backgroundColor: palette?.surface }}>
          <span style={{ color: palette?.accent }}>{item.beats[0]?.label}</span>
          <strong>{item.beats[1]?.label ?? item.tagline}</strong>
          <i style={{ backgroundColor: palette?.accent }} />
        </div>
      )}
      <div className={s.meta}>
        {item.source === 'user' && <Badge tone="accent">我的</Badge>}
        <span>{item.beats.length} 拍</span>
        <span>{item.defaultAspectRatio}</span>
      </div>
      <div className={s.beats} aria-hidden="true">
        {item.beats.map((beat, index) => (
          <i key={index} style={{ flexGrow: beat.targetSeconds }} title={beat.label} />
        ))}
      </div>
    </div>
  );
}

/** 配方只提供结构与建议风格，选择时不创建作品，也不替换已输入的主题。 */
export function BlueprintGallery({
  templates,
  selected,
  creating,
  onSelect,
  onStart,
}: {
  templates: Catalog;
  selected: Blueprint | undefined;
  creating: boolean;
  onSelect: (item: Blueprint) => void;
  onStart: (item: Blueprint) => void;
}) {
  const [genre, setGenre] = useState<(typeof genres)[number]['value']>('all');
  const visible = templates.blueprints.filter((item) => genre === 'all' || item.genre === genre);
  return (
    <section aria-label="成片配方" className={s.gallery}>
      <header>
        <h2>成片配方</h2>
        <SegmentedControl label="配方题材" options={genres} value={genre} onChange={setGenre} />
      </header>
      {visible.length === 0 && <small role="status">这个题材还没有配方</small>}
      <div className={s.grid}>
        {visible.map((item) => {
          const kit =
            templates.styleKits.find((k) => k.id === item.defaultStyleKitId) ??
            findBuiltinStyleKit(item.defaultStyleKitId);
          return (
            <article key={item.id} className={s.card} data-selected={item.id === selected?.id}>
              <BlueprintPreview item={item} kit={kit} />
              <div className={s.body}>
                <h3>{item.name}</h3>
                <p>{item.tagline}</p>
                {kit && <small>推荐风格 · {kit.name}</small>}
              </div>
              <footer>
                <Button
                  className={s.fill}
                  aria-label={'填入配方 ' + item.name}
                  aria-pressed={item.id === selected?.id}
                  disabled={creating}
                  onClick={() => onSelect(item)}
                >
                  填入配方
                </Button>
                <Button
                  className={s.start}
                  variant="subtle"
                  aria-label={'用这个配方开始 ' + item.name}
                  disabled={creating}
                  onClick={() => onStart(item)}
                >
                  用这个配方开始
                </Button>
              </footer>
            </article>
          );
        })}
      </div>
    </section>
  );
}
