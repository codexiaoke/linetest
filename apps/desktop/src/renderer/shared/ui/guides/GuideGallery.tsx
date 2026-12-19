import { type ReactNode } from 'react';
import { Film01Icon, PlusSignIcon } from '@hugeicons/core-free-icons';
import { sameCreativeGuide, type LibraryGuide } from '@linetest/contracts';
import { GuideCard } from './GuideCard';
import { Button } from '../controls/Button';
import { TextField } from '../controls/Field';
import { Icon } from '../primitives/Icon';
import { useGuideFilter, guideResults } from './GuideFilter';
import s from './GuideGallery.module.css';

/** 首页、作品新建和工作台共用一份画廊。作品独有的文字副本不伪装成本机可编辑的模板。 */
export function GuideGallery({
  guides,
  heading,
  filter,
  active,
  open,
  clear,
  back,
}: {
  guides: readonly LibraryGuide[];
  heading?: ReactNode;
  filter?: ReturnType<typeof useGuideFilter>;
  active?: LibraryGuide | undefined;
  open: (item?: LibraryGuide) => void;
  clear?: () => void;
  back?: () => void;
}) {
  const local = useGuideFilter();
  const { items, tabs, searchable, query, search } = guideResults(guides, filter ?? local);
  const detached = active && !guides.some((guide) => sameCreativeGuide(guide, active));
  const write = (
    <Button size="md" variant="primary" onClick={() => open()}>
      <Icon icon={PlusSignIcon} />
      新建模板
    </Button>
  );
  return (
    <section className={s.library} aria-label="创作模板库">
      <div className={s.tools}>
        {heading}
        {back && <Button onClick={back}>返回</Button>}
        <div className={s.actions}>
          {searchable && (
            <TextField
              type="search"
              aria-label="搜索模板"
              placeholder="搜索模板"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          )}
          {active && <Button onClick={clear}>移除模板</Button>}
          {!!guides.length && write}
        </div>
      </div>
      {tabs}
      {detached && (
        <div className={s.saved}>
          <strong>此作品使用的版本 · {active.name}</strong>
          <p>{active.body}</p>
          <small>与本机模板库不一致，导演的修改需手动确认。</small>
        </div>
      )}
      {!guides.length ? (
        <div className={s.empty}>
          <div className={s.mark}>
            <Icon icon={Film01Icon} size={30} />
          </div>
          <h2>把喜欢的剪法存成模板</h2>
          <p>写下镜头、节奏或旁白偏好，下次创作就能直接选用。</p>
          {write}
        </div>
      ) : items.length ? (
        <div className={s.grid}>
          {items.map((guide) => (
            <GuideCard
              key={guide.id + ':' + guide.previewRevision}
              guide={guide}
              selected={!!active && sameCreativeGuide(guide, active)}
              open={() => open(guide)}
            />
          ))}
        </div>
      ) : (
        <div className={s.empty}>
          没找到匹配的模板<Button onClick={() => search('')}>清空搜索</Button>
        </div>
      )}
    </section>
  );
}

/** 直接选择底稿，不在编辑流程中再打开详情弹窗。空白卡也能用键盘直接进入。 */
export function GuideStart({
  guides,
  pick,
  filter,
  cancel,
}: {
  guides: readonly LibraryGuide[];
  pick: (item?: LibraryGuide) => void;
  filter: ReturnType<typeof useGuideFilter>;
  cancel: () => void;
}) {
  const { items, tabs, searchable, query, search } = guideResults(guides, filter);
  const builtin = items.filter((item) => item.builtin);
  const personal = items.filter((item) => !item.builtin);
  const card = (guide: LibraryGuide) => (
    <GuideCard key={guide.id} guide={guide} selected={false} starting open={() => pick(guide)} />
  );
  return (
    <section className={s.library} aria-label="选择起点">
      <div className={s.tools}>
        <h3>想从哪里开始？</h3>
        {searchable && (
          <div className={s.actions}>
            <TextField
              type="search"
              aria-label="搜索底稿"
              placeholder="搜索底稿"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </div>
        )}
      </div>
      {tabs}
      <div className={s.grid + ' ' + s.starts}>
        <Button autoFocus className={s.blank} onClick={() => pick()}>
          <Icon icon={PlusSignIcon} size={22} />
          <strong>空白模板</strong>
          <small>写一句话就能保存</small>
        </Button>
        {builtin.map(card)}
      </div>
      {!!personal.length && (
        <>
          <h3>我的模板</h3>
          <div className={s.grid + ' ' + s.personal}>{personal.map(card)}</div>
        </>
      )}
      {!items.length && !!query.trim() && <small>没有找到匹配的模板</small>}
      <div className={s.tools}>
        <Button onClick={cancel}>返回</Button>
        <small>从已有模板开始会创建副本，原模板保持不变。</small>
      </div>
    </section>
  );
}
