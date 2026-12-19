import { useState, type ReactNode } from 'react';
import { Film01Icon, PlusSignIcon, PlayCircleIcon, Tick02Icon } from '@hugeicons/core-free-icons';
import { sameCreativeGuide, type LibraryGuide } from '@linetest/contracts';
import { videoMediaUrl } from '../../state/video-proxies';
import { Button } from '../controls/Button';
import { TextField } from '../controls/Field';
import { Icon } from '../primitives/Icon';
import s from './GuideGallery.module.css';

function tint(id: string) {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return Math.abs(hash) % 5;
}

export function guideVideo(guide: LibraryGuide) {
  return guide.previewRevision === undefined
    ? undefined
    : videoMediaUrl('guide', guide.id, guide.previewRevision);
}

/** 卡片只按展示素材排版。悬停才装载有封面的预览，离开时卸载并回到静帧。 */
function GuideCard({
  guide,
  selected,
  starting = false,
  open,
}: {
  guide: LibraryGuide;
  selected: boolean;
  starting?: boolean;
  open: () => void;
}) {
  const [portrait, setPortrait] = useState(false);
  const [playing, play] = useState(false);
  const [failed, fail] = useState(false);
  const src = guideVideo(guide);
  const motion = src && !failed;
  const covered = !!guide.cover || motion;
  return (
    <Button
      className={s.card}
      data-tint={tint(guide.id)}
      data-portrait={portrait}
      data-media={covered}
      data-selected={selected}
      aria-label={
        (starting ? '基于模板 ' : '查看模板 ') + guide.name + (selected ? '，当前使用' : '')
      }
      onPointerEnter={() => play(true)}
      onPointerLeave={() => play(false)}
      onClick={() => {
        play(false);
        open();
      }}
    >
      {guide.cover && (
        <img
          src={guide.cover}
          alt=""
          loading="lazy"
          onLoad={({ currentTarget: img }) => setPortrait(img.naturalHeight > img.naturalWidth)}
        />
      )}
      {motion && (playing || !guide.cover) && (
        <video
          key={playing ? 'loop' : 'still'}
          src={src}
          muted
          loop
          playsInline
          autoPlay={playing}
          preload="metadata"
          onError={() => fail(true)}
          onLoadedMetadata={({ currentTarget: video }) => {
            if (!guide.cover) setPortrait(video.videoHeight > video.videoWidth);
            if (!playing) video.currentTime = Math.min(video.duration / 4, 1);
          }}
        />
      )}
      <GuideCaption guide={guide} covered={!!covered} starting={starting} />
      {selected ? (
        <span className={s.check}>
          <Icon icon={Tick02Icon} />
        </span>
      ) : (
        motion &&
        !playing && (
          <span className={s.play}>
            <Icon icon={PlayCircleIcon} size={21} />
          </span>
        )
      )}
    </Button>
  );
}

/** 首页、作品新建和工作台共用一份画廊。作品独有的文字副本不伪装成本机可编辑的模板。 */
export function GuideGallery({
  guides,
  heading,
  active,
  open,
  clear,
  back,
}: {
  guides: readonly LibraryGuide[];
  heading?: ReactNode;
  active?: LibraryGuide | undefined;
  open: (item?: LibraryGuide) => void;
  clear?: () => void;
  back?: () => void;
}) {
  const [query, search] = useState('');
  const searchable = guides.length > 12;
  const items = filterGuides(guides, searchable ? query : '');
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
  cancel,
}: {
  guides: readonly LibraryGuide[];
  pick: (item?: LibraryGuide) => void;
  cancel: () => void;
}) {
  const [query, search] = useState('');
  const items = filterGuides(guides, query);
  const builtin = items.filter((item) => item.builtin);
  const personal = items.filter((item) => !item.builtin);
  const card = (guide: LibraryGuide) => (
    <GuideCard key={guide.id} guide={guide} selected={false} starting open={() => pick(guide)} />
  );
  return (
    <section className={s.library} aria-label="选择起点">
      <div className={s.tools}>
        <h3>想从哪里开始？</h3>
        {guides.length > 12 && (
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

function filterGuides(guides: readonly LibraryGuide[], query: string) {
  const term = query.trim().toLocaleLowerCase();
  return !term
    ? guides
    : guides.filter(({ name, description, body }) =>
        [name, description, body].some((text) => text.toLocaleLowerCase().includes(term)),
      );
}

function GuideCaption({
  guide,
  covered,
  starting,
}: {
  guide: LibraryGuide;
  covered: boolean;
  starting: boolean;
}) {
  return (
    <span className={s.caption}>
      <strong>{guide.name}</strong>
      {!covered && <span>{guide.body}</span>}
      {starting && <small>{guide.design ? '沿用排版和动效' : '只参考文字'}</small>}
    </span>
  );
}
