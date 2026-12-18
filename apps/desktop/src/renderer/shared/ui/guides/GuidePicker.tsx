import { useId, useLayoutEffect, useState } from 'react';
import { usePopup } from '../usePopup';
import popup from '../Popup.module.css';
import { ArrowDown01Icon, Film01Icon, PlusSignIcon } from '@hugeicons/core-free-icons';
import { sameCreativeGuide, type LibraryGuide, type WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../model/workbench-view';
import { Button } from '../controls/Button';
import { Dialog } from '../overlays/Dialog';
import { Icon } from '../primitives/Icon';
import { GuidePanel, guidePanelTitle, type Panel } from './GuidePanel';
import s from './GuidePicker.module.css';

type Legacy = WorkbenchSnapshot['templates']['blueprints'][number];
export type TemplateChoice = LibraryGuide | Legacy;

type Props = {
  guides: readonly LibraryGuide[];
  legacy?: readonly Legacy[] | undefined;
  active?: TemplateChoice | undefined;
  send: Send;
  choose: (item?: TemplateChoice) => Promise<boolean>;
  compact?: boolean;
  show: (panel: Panel) => void;
  disabled?: boolean;
  missingId?: string | undefined;
};

function GuideRow({
  guide,
  edit,
  remove,
  choose,
}: {
  guide: TemplateChoice;
  edit?: (guide: LibraryGuide) => void;
  remove?: (guide: LibraryGuide) => void;
  choose?: () => void;
}) {
  const [expanded, toggle] = useState(false);
  const old = 'directorNotes' in guide;
  const cover = old ? guide.thumbnailDataUrl : guide.cover;
  return (
    <div className={s.item}>
      <div className={s.content}>
        <Button className={s.summary} aria-expanded={expanded} onClick={() => toggle(!expanded)}>
          {cover ? (
            <img className={s.thumb} alt="" src={cover} />
          ) : (
            <span className={s.thumb}>
              <Icon icon={Film01Icon} />
            </span>
          )}
          <span className={s.meta}>
            <strong>{guide.name}</strong>
            <small>{guide.description}</small>
          </span>
          <Icon icon={ArrowDown01Icon} size={14} />
        </Button>
        {expanded && <p>{old ? guide.directorNotes : guide.body}</p>}
        {expanded && !old && edit && remove && (
          <div className={s.actions}>
            <Button onClick={() => edit(guide)}>编辑模板</Button>
            <Button variant="danger" onClick={() => remove(guide)}>
              从模板库删除
            </Button>
          </div>
        )}
      </div>
      {choose && (
        <Button variant="subtle" aria-label={'使用 ' + guide.name} onClick={choose}>
          使用
        </Button>
      )}
    </div>
  );
}

function guideOptions({ guides, legacy, active, missingId, compact }: Props) {
  const oldId = active && 'directorNotes' in active ? active.id : undefined;
  const personal = legacy?.filter((item) => item.source === 'user' && item.id !== oldId) ?? [];
  const attached = active || missingId;
  const matching =
    active && 'body' in active ? guides.find((item) => sameCreativeGuide(item, active)) : undefined;
  const detached = compact && active && 'body' in active && !matching;
  return { personal, attached, matching, detached };
}

function GuideList({
  options,
  select,
  show,
}: {
  options: Props;
  select: (item?: TemplateChoice) => Promise<void>;
  show: (panel: Panel) => void;
}) {
  const { guides, active, missingId, compact } = options;
  const { personal, attached, matching, detached } = guideOptions(options);
  const otherGuides = guides.filter((guide) => guide !== matching);
  const manage = {
    edit: (edit: LibraryGuide) => show({ edit }),
    remove: (remove: LibraryGuide) => show({ remove }),
  };
  return (
    <div className={s.stack}>
      {attached && (
        <section className={s.group}>
          <div className={s.actions}>
            <strong>当前使用</strong>
            <Button className={s.right} onClick={() => select()}>
              移除模板
            </Button>
          </div>
          {active ? (
            <GuideRow guide={matching ?? active} {...(matching && manage)} />
          ) : (
            <small>旧版模板 {missingId} 已不在本机。</small>
          )}
          {detached && (
            <small>此作品沿用保存时的版本。由于和本机模板库不一致，修改需手动确认。</small>
          )}
        </section>
      )}
      <section className={s.group}>
        <div className={s.actions}>
          {!!otherGuides.length && <strong>我的模板</strong>}
          <Button className={otherGuides.length ? s.right : undefined} onClick={() => show('new')}>
            <Icon icon={PlusSignIcon} size={14} />
            写个模板
          </Button>
        </div>

        {otherGuides.map((guide) => (
          <GuideRow key={guide.id} guide={guide} {...manage} choose={() => select(guide)} />
        ))}
      </section>
      {!!personal.length && (
        <section className={s.group}>
          <strong>旧版模板</strong>
          {personal.map((guide) => (
            <GuideRow key={guide.id} guide={guide} choose={() => select(guide)} />
          ))}
        </section>
      )}
      {compact && <small>从下一轮对话开始参考，已有画面和声音保持不变。</small>}
    </div>
  );
}

/** 只在有可选项时展开轻量浮层。新建和工作台复用同一触发器，各自负责编辑视图。 */
export function GuidePicker(options: Props) {
  const { trigger, panel, open, setOpen } = usePopup();
  const id = useId();
  const { active, compact, missingId, disabled, guides, send, show } = options;
  const name = active?.name ?? (missingId ? '旧版模板' : undefined);
  const { attached, personal } = guideOptions(options);
  const empty = !attached && !guides.length && !personal.length;
  // 重读后再决定是否跳过列表，否则首次手写的模板要等到第二次打开才能选到。
  useLayoutEffect(() => {
    if (!open) return;
    if (empty) {
      setOpen(false);
      show('new');
    } else {
      panel.current?.querySelector<HTMLButtonElement>('button[aria-expanded]')?.focus();
    }
  }, [open, panel, empty, setOpen, show]);

  async function toggle() {
    if (open) return setOpen(false);
    if (!empty) setOpen(true);
    const refreshed = await send({ type: 'refresh_template_catalog', guidesOnly: true });
    if (empty && refreshed && trigger.current === document.activeElement) setOpen(true);
  }
  function close() {
    setOpen(false);
    trigger.current?.focus();
  }
  return (
    <>
      <Button
        ref={trigger}
        className={compact ? s.compact : s.trigger}
        onClick={toggle}
        disabled={disabled}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={'创作模板，' + (name ?? '不使用')}
        title={name ?? (empty ? '写个模板' : '选择创作模板')}
      >
        <Icon icon={Film01Icon} size={15} />
        <span>{name ?? '创作模板'}</span>
        {!empty && <Icon icon={ArrowDown01Icon} size={13} />}
      </Button>
      {open && !empty && (
        <div
          ref={panel}
          id={id}
          popover="manual"
          role="group"
          aria-label="创作模板"
          className={popup.popup + ' ' + s.picker}
        >
          <GuideList
            options={options}
            select={async (item) => {
              if (await options.choose(item)) close();
            }}
            show={(next) => {
              close();
              options.show(next);
            }}
          />
        </div>
      )}
    </>
  );
}

/** 正式作品里的快照优先于库里的同名版本，旧配方即便丢失也可解除。 */
export function WorkGuidePicker({ snapshot, send }: { snapshot: WorkbenchSnapshot; send: Send }) {
  const [panel, show] = useState<Panel>();
  const { view, creativeGuides, templates } = snapshot;
  if (view.status === 'empty') return null;
  const context = view.work.templateContext;
  const active =
    context?.guide ?? templates.blueprints.find((item) => item.id === context?.blueprintId);
  const close = () => show(undefined);
  const choose = (item?: TemplateChoice) =>
    send({ type: 'set_creative_guide', id: item?.id ?? null });
  return (
    <>
      <GuidePicker
        compact
        active={active}
        missingId={active ? undefined : context?.blueprintId}
        guides={creativeGuides}
        send={send}
        disabled={view.status !== 'base'}
        choose={choose}
        show={show}
      />
      {panel && (
        <Dialog title={guidePanelTitle(panel)} size="creation" close={close}>
          <GuidePanel panel={panel} send={send} back={close} choose={choose} manage />
        </Dialog>
      )}
    </>
  );
}
