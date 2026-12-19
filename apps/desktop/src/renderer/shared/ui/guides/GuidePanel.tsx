import { useState } from 'react';
import type { LibraryGuide } from '@linetest/contracts';
import type { Send } from '../../model/workbench-view';
import { Button } from '../controls/Button';
import { Disclosure } from '../overlays/Disclosure';
import { Dialog } from '../overlays/Dialog';
import { GuideEditor } from './GuideEditor';
import { GuideGallery, guideVideo } from './GuideGallery';
import s from './GuidePicker.module.css';

export type Panel =
  'gallery' | 'new' | { detail: LibraryGuide } | { edit: LibraryGuide } | { remove: LibraryGuide };

export function guidePanelTitle(panel: Panel) {
  if (panel === 'gallery') return '选择创作模板';
  if (panel === 'new') return '写个模板';
  if ('detail' in panel) return '模板详情';
  if ('edit' in panel) return panel.edit.builtin ? '另存为我的模板' : '编辑模板';
  return '从模板库删除';
}

export function guidePanelSize(panel: Panel) {
  if (panel === 'gallery') return 'gallery';
  if (
    typeof panel === 'object' &&
    'detail' in panel &&
    (panel.detail.cover || panel.detail.previewRevision !== undefined)
  )
    return 'gallery';
  return 'creation';
}

type Choices = {
  guides: readonly LibraryGuide[];
  active?: LibraryGuide | undefined;
  send: Send;
  back: () => void;
  choose: (guide?: LibraryGuide) => Promise<boolean>;
};

/** 首页和导演选择器各自只有一层弹窗。新建时直接在已有窗口中切换同样的内容。 */
export function GuideDialog({ initial, ...props }: Choices & { initial: Panel }) {
  const [panel, show] = useState(initial);
  return (
    <Dialog title={guidePanelTitle(panel)} size={guidePanelSize(panel)} close={props.back}>
      <GuidePanel {...props} panel={panel} show={show} manage fromCenter={initial !== 'gallery'} />
    </Dialog>
  );
}

function GuideDetail({
  item,
  show,
  select,
  back,
}: {
  item: LibraryGuide;
  show: (next: Panel) => void;
  select: () => void;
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
        {failed && <small role="status">预览无法播放，仍可使用模板。</small>}
        {item.description !== item.body && <small>{item.description}</small>}
        {item.design ? (
          <>
            <p>
              沿用样片的排版和动效。告诉导演你的主题，可以换字、换主图，也可以改成
              {item.design.aspectRatio === '9:16' ? '横屏' : '竖屏'}。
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
        <div className={s.actions}>
          <Button onClick={() => show({ edit: item })}>
            {item.builtin ? '另存为我的模板' : '编辑模板'}
          </Button>
          {!item.builtin && (
            <Button variant="danger" onClick={() => show({ remove: item })}>
              从模板库删除
            </Button>
          )}
        </div>
        <div className={s.actions}>
          <Button onClick={back}>返回</Button>
          <Button className={s.right} size="md" variant="primary" onClick={select}>
            使用模板
          </Button>
        </div>
      </div>
    </div>
  );
}

/** 工作台里的库管理不改已经保存的作品副本，创建中则及时清除已删条目的选择。 */
export function GuidePanel({
  panel,
  show,
  guides,
  active,
  send,
  back,
  choose,
  manage = false,
  fromCenter = false,
}: Choices & {
  panel: Panel;
  show: (next: Panel) => void;
  manage?: boolean;
  fromCenter?: boolean;
}) {
  async function select(item?: LibraryGuide) {
    if (await choose(item)) back();
  }
  if (panel === 'gallery') {
    return (
      <GuideGallery
        guides={guides}
        active={active}
        back={back}
        clear={() => select()}
        open={(detail) => show(detail ? { detail } : 'new')}
      />
    );
  }
  if (panel === 'new' || 'edit' in panel) {
    return (
      <GuideEditor
        item={panel === 'new' ? undefined : panel.edit}
        send={send}
        back={back}
        manage={manage}
        choose={choose}
        cancel={() => {
          if (panel !== 'new') show({ detail: panel.edit });
          else if (fromCenter) back();
          else show('gallery');
        }}
      />
    );
  }
  if ('detail' in panel) {
    return (
      <GuideDetail
        item={panel.detail}
        show={show}
        select={() => select(panel.detail)}
        back={fromCenter ? back : () => show('gallery')}
      />
    );
  }
  const item = panel.remove;
  async function confirmRemove() {
    if (!(await send({ type: 'delete_creative_guide', id: item.id }))) return;
    if (!manage && active?.id === item.id) await choose();
    back();
  }
  return (
    <div className={s.stack}>
      <p>删除「{item.name}」和它的预览？已使用它的作品会保留原有内容。</p>
      <div className={s.actions}>
        <Button autoFocus onClick={() => show({ detail: item })}>
          取消
        </Button>
        <Button variant="danger" className={s.right} onClick={confirmRemove}>
          确认删除
        </Button>
      </div>
    </div>
  );
}
