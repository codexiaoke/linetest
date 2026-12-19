import { useState } from 'react';
import { Copy01Icon, Delete02Icon, ArrowRight01Icon } from '@hugeicons/core-free-icons';
import type { LibraryGuide } from '@linetest/contracts';
import { DropdownMenu } from '../overlays/DropdownMenu';
import { Button } from '../controls/Button';
import { Disclosure } from '../overlays/Disclosure';
import { Icon } from '../primitives/Icon';
import { guideVideo } from './GuideCard';
import s from './GuidePicker.module.css';

/** 内置模板可用换题示例下的 Markdown 列表给新作品预填首句。只在模板中心提供，不能替换已有草稿。 */
function GuideTopics({ body, select }: { body: string; select: (prompt: string) => void }) {
  const examples = body.split(/^换题示例\s*$/mu)[1];
  const topics = examples
    ?.split(/\r?\n/u)
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2).trim())
    .filter(Boolean);
  if (!topics?.length) return null;
  return (
    <div className={s.topics}>
      <strong>从一个选题开始</strong>
      {topics.map((topic) => (
        <Button key={topic} onClick={() => select(topic)}>
          {topic}
          <Icon icon={ArrowRight01Icon} size={15} />
        </Button>
      ))}
    </div>
  );
}
export function GuideDetail({
  fromCenter,
  item,
  show,
  select,
  back,
}: {
  item: LibraryGuide;
  show: (next: { copy: LibraryGuide } | { edit: LibraryGuide } | { remove: LibraryGuide }) => void;
  select: (prompt?: string) => void;
  fromCenter: boolean;
  back: () => void;
}) {
  const [failed, fail] = useState(false);
  const [portrait, setPortrait] = useState(false);
  const video = guideVideo(item);
  const media =
    video && !failed ? (
      <video
        controls
        playsInline
        muted
        autoPlay
        loop
        src={video}
        poster={item.cover}
        onLoadedMetadata={({ currentTarget }) =>
          setPortrait(currentTarget.videoHeight > currentTarget.videoWidth)
        }
        onError={() => fail(true)}
      />
    ) : (
      item.cover && (
        <img
          src={item.cover}
          alt={item.name}
          onLoad={({ currentTarget }) =>
            setPortrait(currentTarget.naturalHeight > currentTarget.naturalWidth)
          }
        />
      )
    );
  return (
    <div className={s.detail}>
      {media && (
        <div className={s.stage} data-portrait={portrait}>
          {media}
        </div>
      )}
      <div className={s.copy}>
        <h3>{item.name}</h3>
        {failed && <small role="status">样片无法播放，仍可使用模板。</small>}
        {item.description !== item.body && <small>{item.description}</small>}
        {item.design ? (
          <>
            <p>
              沿用模板的排版和动效，默认{item.design.aspectRatio === '9:16' ? '竖屏' : '横屏'}。
              新建作品时可以切换画幅。
            </p>
            <Disclosure title="查看创作指导和示例">
              <p>{item.body}</p>
            </Disclosure>
          </>
        ) : (
          <>
            {video && <small>样片供参考，导演会根据你的描述重新创作。</small>}
            <p>{item.body}</p>
          </>
        )}
        {fromCenter && item.builtin && <GuideTopics body={item.body} select={select} />}
        <div className={s.actions}>
          {item.builtin ? (
            <Button onClick={() => show({ copy: item })}>以此为底做模板</Button>
          ) : (
            <>
              <Button onClick={() => show({ edit: item })}>编辑模板</Button>
              <DropdownMenu
                label="更多模板操作"
                items={[
                  { label: '复制模板', icon: Copy01Icon, run: () => show({ copy: item }) },
                  { label: '从模板库删除', icon: Delete02Icon, run: () => show({ remove: item }) },
                ]}
              />
            </>
          )}
        </div>
        <div className={s.actions}>
          <Button onClick={back}>返回</Button>
          <Button className={s.right} size="md" variant="primary" onClick={() => select()}>
            使用模板
          </Button>
        </div>
      </div>
    </div>
  );
}
